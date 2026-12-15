// @ts-check
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Briefcase,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  Download,
  Flame,
  Mail,
  MessageCircle,
  Package,
  Plus,
  Printer,
  Save,
  Search,
  Trash2,
  X
} from 'lucide-react'
import { PAYMENT_METHOD_PLAIN_OPTIONS } from '../constants/paymentMethods'
import { useSettings } from '../app-context'
import { localToday } from '../utils/localDate'
import {
  computeDayUseBaseTotal,
  computeDayUseEndTime,
  DAY_USE_PRICING_MODES,
  DAY_USE_STATUS_OPTIONS,
  describeDayUseOperatingDays,
  effectiveDayUseSessionLimit,
  evaluateDayUseRules,
  evaluateDayUseSlotRules,
  findDayUseActivityByName,
  findDayUseResourceConflict,
  normalizeDayUseActivityTypeForStorage,
  normalizeDayUseExtraPreset,
  normalizeDayUsePricingMode,
  normalizeDayUseResource,
  normalizeDayUseStartTime,
  normalizeDayUseStatus,
  normalizeDayUseTemplate,
  normalizeUsualStartTimes,
  resolveDayUseConfigSaveResult,
  resolveDayUseResources,
  resolveDayUseTemplates,
  validateDayUseActivityDraft
} from '../../../shared/dayUseConfig'
import {
  formatDayUseStatus,
  getDayUseAccessSummary,
  getDayUseActivityIdentity,
  getDayUseActivityLabel,
  isDayUseChargedToBooking,
  isSameDayUseActivity,
  normalizeDayUseReportRow,
  summarizeDayUseExtras
} from '../../../shared/dayUseReporting'
import {
  DAY_USE_CHARGE_PENDING,
  DAY_USE_CHARGE_POSTED,
  DAY_USE_CHARGE_QUEUED,
  describeDayUseChargeMarker,
  postDayUseCharge,
  resolveDayUseChargeState
} from '../../../shared/dayUseCharge'
import { ErrorNotice } from './shared/ErrorNotice'

const PAYMENT_METHODS = PAYMENT_METHOD_PLAIN_OPTIONS
// Day Use charges the guest's booking ledger instead of taking a tender.
// Kept local to Day Use so the shared payment constants stay untouched.
// Friendly labels for the stored activity_type bucket.
/** @type {Record<string, string|undefined>} */
const ACTIVITY_TYPE_LABELS = {
  pool: 'Pool access',
  facility: 'Facility access',
  braai: 'Braai area',
  mixed: 'Mixed access'
}
const CHARGE_TO_BOOKING_PAYMENT = DAY_USE_CHARGE_POSTED
// Internal pending state: the entry exists and is counted as Day Use revenue
// until the booking charge has posted. It is deliberately NOT the same string
// as CHARGE_TO_BOOKING_PAYMENT so reporting excludes only posted charges.
const CHARGE_TO_BOOKING_PENDING_PAYMENT = DAY_USE_CHARGE_PENDING
const DAY_USE_BOOKING_OWNED_TENDERS = new Set([
  DAY_USE_CHARGE_POSTED,
  DAY_USE_CHARGE_PENDING,
  DAY_USE_CHARGE_QUEUED
].map((value) => value.toLowerCase()))
/** A tender that means the booking ledger owns this debt, so the desk must
 * not collect it a second time. */
/** @param {unknown} value */
const isBookingOwnedTender = (value) => DAY_USE_BOOKING_OWNED_TENDERS.has(String(value || '').trim().toLowerCase())
/** An unknown runtime key intentionally still indexes to undefined. */
/** @type {Record<string, string|undefined>} */
const PRICING_MODE_LABELS = {
  per_person: 'Per person',
  flat: 'Flat fee',
  hourly: 'Hourly',
  package: 'Package'
}
/** @type {Record<string, string|undefined>} */
const STATUS_LABELS = {
  reserved: 'Reserved',
  checked_in: 'Checked in',
  active: 'Active',
  completed: 'Completed',
  cancelled: 'Cancelled'
}

/** Current pool_day_use list fields plus fields read by legacy/cache-backed UI paths. IPC/cache rows are not runtime-validated. The online list projection omits guest, phone, template, activity, duration, payment, extras and sync fields, so those remain absent on that path; this view does not imply they were fetched or validated. Main's getPoolDayUse merges the durable charge marker before returning rows, which is the producer for the additional marker fields below. */
/** @typedef {{id: string, date: string, status: string, adults?: number|string, children?: number|string, fee_per_adult?: number|string, fee_per_child?: number|string, flat_fee?: number|string, hourly_rate?: number|string, package_fee?: number|string, total?: number|string, deposit_amount?: number|string, balance_due?: number|string, start_time?: string|null, end_time?: string|null, duration_hours?: number|string, pricing_mode?: string|null, resource_key?: string|null, resource_name?: string|null, notes?: string|null, service_notes?: string|null, guest_name?: string|null, phone?: string|null, template_name?: string|null, activity_type?: string|null, includes_braai?: boolean, payment_method?: string|null, invoice_number?: string|null, extras?: DayUseExtraExpectedView[], _pending_sync?: boolean, _sync_state?: string|null, _sync_error?: string|null, created_at?: string|null, updated_at?: string|null, _booking_charge_state?: string|null, _booking_charge_booking_id?: string|null, _booking_charge_booking_number?: string|null, _booking_charge_total?: number|string|null, _booking_charge_previous_method?: string|null, _booking_charge_expected_updated_at?: string|null, _booking_charge_queued_charge_id?: string|null, _booking_charge_intent?: unknown}} DayUseEntryExpectedView */
/** @typedef {{id?: string, inventory_item_id?: string|null, name: string, quantity: number|string, unit_price: number|string, unit?: string|null, subtotal?: number|string}} DayUseExtraExpectedView */
/** Controlled form drafts are string-valued; this expected view does not validate malformed seed values. */
/** @typedef {{id: string, inventory_item_id: string, name: string, quantity: string, unit_price: string, unit: string}} DayUseExtraDraftExpectedView */
/** Inventory item fields consumed when linking extras; inventory remains read-only to this form. */
/** @typedef {{id: string, name: string, unit?: string|null, current_stock?: number|string, selling_price?: number|string|null}} DayUseInventoryItemExpectedView */
/** Editable strings mirror the existing form's controlled-input representation. */
/** @typedef {{key: string, name: string, description: string, activity_type: string, includes_pool: boolean, includes_facility_access: boolean, includes_braai: boolean, pricing_mode: string, fee_per_adult: string, fee_per_child: string, flat_fee: string, hourly_rate: string, package_name: string, package_fee: string, default_duration_hours: string, capacity_per_slot: string, min_participants: string, max_participants: string, min_age: string, operating_days: number[], season_start: string, season_end: string, closed_dates: string[], resource_needs: {resource_key: string, resource_name: string, quantity: number}[], usual_start_times: string[], archived: boolean, bundled_extras: DayUseExtraDraftExpectedView[]}} DayUseTemplateDraftExpectedView */
/** Shared normalizer output used by getConfig/saveConfig, with numeric pricing retained. */
/** `normalizeDayUseTemplate` in shared/dayUseConfig.js supplies these normalized fields; this view does not validate its IPC/cache input. */
/** @typedef {{key: string, name: string, description: string, activity_type: string, includes_pool: boolean, includes_facility_access: boolean, includes_braai: boolean, pricing_mode: string, fee_per_adult: number, fee_per_child: number, flat_fee: number, hourly_rate: number, package_name: string, package_fee: number, default_duration_hours: number, min_participants: number, max_participants: number, min_age: number, capacity_per_slot: number, operating_days: number[], season_start: string, season_end: string, closed_dates: string[], resource_needs: {resource_key: string, resource_name: string, quantity: number}[], usual_start_times: string[], archived: boolean, bundled_extras: DayUseExtraExpectedView[]}} DayUseTemplateConfigExpectedView */
/** @typedef {{templates: DayUseTemplateConfigExpectedView[], resources: {key: string, name: string, type: string, notes: string}[], updated_at?: string|null}} DayUseConfigExpectedView */
/** @typedef {{date: string, guest_name: string, phone: string, adults: string, children: string, fee_per_adult: string, fee_per_child: string, flat_fee: string, hourly_rate: string, duration_hours: string, package_name: string, package_fee: string, payment_method: string, deposit_amount: string, notes: string, service_notes: string, activity_type: string, includes_pool: boolean, includes_facility_access: boolean, includes_braai: boolean, extras: DayUseExtraDraftExpectedView[], template_key: string, template_name: string, activity_rules: DayUseTemplateConfigExpectedView|null, pricing_mode: string, start_time: string, status: string, resource_key: string, resource_name: string, resource_type: string, intent_id: string}} DayUseFormExpectedView */
/** Booking rows are forwarded from the existing booking list; these fields remain unvalidated IPC data. */
/** @typedef {{id: string, status?: string|null, customer_name?: string|null, guest_name?: string|null, booking_number?: string|null, updated_at?: string|null, room_number?: string|number|null, room_name?: string|null, check_in?: string|null, check_out?: string|null, balance_due?: number|string|null}} DayUseBookingOptionExpectedView */
/** @typedef {{id?: string, _booking_charge_state?: string|null, payment_method?: string|null, _booking_charge_booking_number?: string|null, _booking_charge_booking_id?: string|null, _booking_charge_total?: number|string|null, total?: number|string|null, template_name?: string|null, guest_name?: string|null, date?: string|null, _booking_charge_previous_method?: string|null, _booking_charge_expected_updated_at?: string|null, _booking_charge_intent?: unknown, _booking_charge_queued_charge_id?: string|null}} DayUsePendingChargeExpectedView */
/** A charge can come from durable markers or a new in-memory failure; the extra retry metadata is absent on the latter. */
/** @typedef {{entryId: string, bookingId: string, bookingNumber: string, total: number, activityName: string, guestName: string, date: string, previousPaymentMethod: string, bookingUpdatedAt?: string, intent?: unknown, queuedChargeId?: string, chargePosted: boolean|null, state: string, message: string}} DayUseUnresolvedChargeExpectedView */
/** @typedef {{date: string, key: string, name: string, description: string, activity_type: string, includes_pool: boolean, includes_facility_access: boolean, includes_braai: boolean, pricing_mode: string, fee_per_adult: number|string, fee_per_child: number|string, flat_fee: number|string, hourly_rate: number|string, package_name: string, package_fee: number|string, default_duration_hours: number|string, bundled_extras: DayUseExtraExpectedView[], capacity_per_slot: number|string, min_participants: number|string, max_participants: number|string, min_age: number|string, operating_days: number[], season_start: string, season_end: string, closed_dates: string[], resource_needs: {resource_key: string, resource_name: string, quantity: number}[], usual_start_times: string[], archived: boolean}} DayUseTemplateSeedExpectedView */
/** Expected getConfig shape from main's pool config reader. Older cached data may use the alternate property names; IPC input remains unvalidated. */
/** @typedef {{templates: DayUseTemplateConfigExpectedView[]|undefined, day_use_templates: DayUseTemplateConfigExpectedView[]|undefined, resources: {key: string, name: string, type: string, notes: string}[]|undefined, day_use_resources: {key: string, name: string, type: string, notes: string}[]|undefined, updated_at: string|null|undefined}} DayUseConfigReadExpectedView */
/** Expected error-message field used by existing catch fallbacks; thrown values remain unvalidated. */
/** @typedef {{message?: string}|null|undefined} DayUseErrorMessageExpectedView */
/** @typedef {{id?: string|null, total?: number|string|null, capacityUnverified?: boolean, deleted?: boolean}|null|undefined} DayUseAddResultExpectedView */
/** @typedef {{offline?: unknown}|null|undefined} DayUseOfflineResultExpectedView */
/** @typedef {{success?: boolean, error?: string}|null|undefined} DayUseActionResultExpectedView */
/** Expected getBillingStatus fields from the main recovery handler; raw IPC result is not validated. */
/** @typedef {{state?: string|null, booking_id?: string|null, entry_total?: number|string|null, resolution?: string|null}|null|undefined} DayUseBillingStatusExpectedView */

const today = () => localToday()

const DAY_USE_DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/**
 * A stable identity for one entry attempt. A timeout after a committed add
 * followed by another Save must replay the same entry, not create a second
 * one (and a second booking charge).
 */
function createDayUseIntentId() {
  try {
    const uuid = globalThis.crypto?.randomUUID?.()
    if (uuid) return String(uuid)
  } catch {
    // Fall through: the main process will mint an id instead.
  }
  return ''
}

/** Read a stored "Group: <name>" first note line back into a group name. */
/** @param {string|null|undefined} notes */
function groupNameFromNotes(notes) {
  const first = String(notes || '').split('\n')[0].trim()
  if (!first.startsWith('Group: ')) return ''
  return first.slice('Group: '.length).trim()
}

/** The operator's notes without the presentation-only group line. */
/** @param {string|null|undefined} notes */
function notesWithoutGroup(notes) {
  const lines = String(notes || '').split(/\r?\n/)
  if (lines[0]?.trim().startsWith('Group: ')) lines.shift()
  return lines.join('\n').trim()
}


/** @param {Partial<DayUseExtraExpectedView> & {id?: string}} [seed] @returns {DayUseExtraDraftExpectedView} */
const createExtraDraft = (seed = {}) => ({
  id: `${Date.now()}-${Math.random()}`,
  inventory_item_id: seed.inventory_item_id || '',
  name: seed.name || '',
  quantity: String(seed.quantity ?? '1'),
  unit_price: String(seed.unit_price ?? ''),
  unit: seed.unit || ''
})

/** @param {Partial<DayUseTemplateSeedExpectedView>} [seed] @returns {DayUseTemplateDraftExpectedView} */
const emptyTemplateDraft = (seed = {}) => ({
  key: seed.key || '',
  name: seed.name || '',
  description: seed.description || '',
  activity_type: seed.activity_type || 'facility',
  includes_pool: seed.includes_pool === true,
  includes_facility_access: seed.includes_facility_access === true,
  includes_braai: seed.includes_braai === true,
  pricing_mode: seed.pricing_mode || 'per_person',
  fee_per_adult: String(seed.fee_per_adult ?? '0'),
  fee_per_child: String(seed.fee_per_child ?? '0'),
  flat_fee: String(seed.flat_fee ?? '0'),
  hourly_rate: String(seed.hourly_rate ?? '0'),
  package_name: seed.package_name || '',
  package_fee: String(seed.package_fee ?? '0'),
  default_duration_hours: String(seed.default_duration_hours ?? '0'),
  capacity_per_slot: String(effectiveDayUseSessionLimit(seed)),
  min_participants: String(seed.min_participants ?? '0'),
  max_participants: String(effectiveDayUseSessionLimit(seed)),
  min_age: String(seed.min_age ?? '0'),
  // An activity always opens with every day selected; validation requires at
  // least one open day, so a blank list must never be the default state.
  operating_days: Array.isArray(seed.operating_days) ? seed.operating_days : [0, 1, 2, 3, 4, 5, 6],
  season_start: seed.season_start || '',
  season_end: seed.season_end || '',
  closed_dates: Array.isArray(seed.closed_dates) ? seed.closed_dates : [],
  resource_needs: Array.isArray(seed.resource_needs) ? seed.resource_needs : [],
  usual_start_times: Array.isArray(seed.usual_start_times) ? seed.usual_start_times : [],
  archived: seed.archived === true,
  bundled_extras: Array.isArray(seed.bundled_extras) ? seed.bundled_extras.map((extra) => createExtraDraft(extra)) : []
})

const emptyResourceDraft = () => ({
  key: '',
  name: '',
  type: 'general',
  notes: ''
})

/** @param {{pool_fee_adult?: number|string|null, pool_fee_child?: number|string|null}|null|undefined} settings @param {Partial<DayUseTemplateSeedExpectedView>} [template] @returns {DayUseFormExpectedView} */
function buildFormFromTemplate(settings, template = {}) {
  // The shared normalizer is the producer for this internal view; its input can
  // still originate in unvalidated IPC/cache data.
  const normalized = normalizeDayUseTemplate(template)
  return {
    date: today(),
    guest_name: '',
    phone: '',
    adults: '1',
    children: '0',
    fee_per_adult: String((normalized.fee_per_adult ?? settings?.pool_fee_adult) || 0),
    fee_per_child: String((normalized.fee_per_child ?? settings?.pool_fee_child) || 0),
    flat_fee: String(normalized.flat_fee || 0),
    hourly_rate: String(normalized.hourly_rate || 0),
    duration_hours: String(normalized.default_duration_hours || 0),
    package_name: normalized.package_name || '',
    package_fee: String(normalized.package_fee || 0),
    payment_method: 'Cash',
    deposit_amount: '0',
    notes: '',
    service_notes: '',
    activity_type: normalized.activity_type,
    includes_pool: normalized.includes_pool === true,
    includes_facility_access: normalized.includes_facility_access !== false,
    includes_braai: normalized.includes_braai === true,
    // This array is produced by normalizeDayUseTemplate; that helper does not
    // validate the untrusted configuration values it reads.
    extras: (normalized.bundled_extras || []).map((extra) => createExtraDraft(extra)),
    template_key: normalized.key,
    template_name: normalized.name,
    // Rule snapshot for the main process fallback.
    activity_rules: normalized,
    pricing_mode: normalized.pricing_mode,
    start_time: '',
    status: 'checked_in',
    resource_key: '',
    resource_name: '',
    resource_type: '',
    intent_id: ''
  }
}

function getStatusClasses(value = '') {
  const normalized = normalizeDayUseStatus(value)
  if (normalized === 'completed') return 'bg-emerald-50 text-emerald-700'
  if (normalized === 'active') return 'bg-cyan-50 text-cyan-700'
  if (normalized === 'reserved') return 'bg-amber-50 text-amber-700'
  if (normalized === 'cancelled') return 'bg-rose-50 text-rose-700'
  return 'bg-slate-100 text-slate-700'
}

/** @param {Partial<DayUseEntryExpectedView>} [entry] */
function getSyncBadge(entry = {}) {
  if (entry?._sync_state === 'failed') {
    return { tone: 'bg-rose-50 text-rose-700', label: 'Sync failed' }
  }
  if (entry?._pending_sync) {
    return { tone: 'bg-amber-50 text-amber-700', label: 'Pending sync' }
  }
  return null
}

function slugifyTemplateFallback(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** @param {Partial<DayUseEntryExpectedView>} [entry] */
function buildSlipReference(entry = {}) {
  return entry?.invoice_number || `DAY-${String(entry?.id || '').slice(0, 8).toUpperCase()}`
}

export default function DayUse() {
  const { settings } = useSettings()
  const currency = settings?.currency || 'P'

  // Main forwards database rows without validating either the response container or row fields.
  const [entries, setEntries] = useState(/** @type {DayUseEntryExpectedView[]} */ ([]))
  const [inventoryItems, setInventoryItems] = useState(/** @type {DayUseInventoryItemExpectedView[]} */ ([]))
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [lastLoadedAt, setLastLoadedAt] = useState('')
  const loadSequence = useRef(0)
  const [selectedDate, setSelectedDate] = useState(today())
  const [showForm, setShowForm] = useState(false)
  const entryDialogInvokerRef = useRef(/** @type {HTMLElement|null} */ (null))
  const [showSetup, setShowSetup] = useState(false)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [activityFilter, setActivityFilter] = useState('all')
  const [resourceFilter, setResourceFilter] = useState('all')
  const [balanceFilter, setBalanceFilter] = useState('all')
  const [dayUseConfig, setDayUseConfig] = useState(/** @type {DayUseConfigExpectedView} */ ({ templates: [], resources: [] }))
  const [view, setView] = useState('desk')
  const [guestListActivity, setGuestListActivity] = useState('')
  const [guestListSlot, setGuestListSlot] = useState('')
  const [guestListStatus, setGuestListStatus] = useState('active')
  const [groupMode, setGroupMode] = useState(false)
  const [groupName, setGroupName] = useState('')
  const [chargeToBooking, setChargeToBooking] = useState(false)
  const [bookingSearch, setBookingSearch] = useState('')
  // The bookings API returns unvalidated IPC data; these fields are the only
  // properties consumed by this picker and are not runtime-validated here.
  const [bookingOptions, setBookingOptions] = useState(/** @type {DayUseBookingOptionExpectedView[]} */ ([]))
  const [selectedBookingId, setSelectedBookingId] = useState('')
  const [capacityUnverified, setCapacityUnverified] = useState(false)
  const [acceptedRuleSignature, setAcceptedRuleSignature] = useState('')
  /** Every unresolved booking charge rebuilt from the durable markers. */
  const [unresolvedCharges, setUnresolvedCharges] = useState(/** @type {DayUseUnresolvedChargeExpectedView[]} */ ([]))
  /** The tender/confirmation dialog for one unresolved charge. */
  const [chargeDialog, setChargeDialog] = useState(/** @type {{kind: 'clear-pending'|'clear-voided', charge: DayUseUnresolvedChargeExpectedView, tender: string, confirmed: boolean}|null} */ (null))
  const [chargeActionBusy, setChargeActionBusy] = useState(false)
  const templates = useMemo(() => resolveDayUseTemplates({ day_use_templates: dayUseConfig.templates }), [dayUseConfig.templates])
  const activeTemplates = useMemo(() => templates.filter((t) => t.archived !== true), [templates])
  const resources = useMemo(() => resolveDayUseResources({ day_use_resources: dayUseConfig.resources }), [dayUseConfig.resources])
  const defaultTemplate = activeTemplates[0] || normalizeDayUseTemplate({})
  const [form, setForm] = useState(buildFormFromTemplate(settings, defaultTemplate))
  const matchedActivity = form.template_name ? findDayUseActivityByName(activeTemplates, form.template_name) : null
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [deleting, setDeleting] = useState(/** @type {string|null} */ (null))
  const [statusUpdating, setStatusUpdating] = useState(/** @type {string|null} */ (null))
  const [settleModal, setSettleModal] = useState(/** @type {DayUseEntryExpectedView|null} */ (null))
  const [settleMethod, setSettleMethod] = useState('Cash')
  const [settleMarkCompleted, setSettleMarkCompleted] = useState(true)
  const [settling, setSettling] = useState(false)
  const [slipEntry, setSlipEntry] = useState(/** @type {DayUseEntryExpectedView|null} */ (null))
  const [slipSaving, setSlipSaving] = useState(false)
  const dayEntries = useMemo(() => entries.filter((entry) => entry?.date === selectedDate), [entries, selectedDate])

  const scheduleActivities = useMemo(() => {
    const names = new Set(activeTemplates.map((t) => t.name).filter(Boolean))
    for (const entry of dayEntries) {
      const name = entry.template_name || getDayUseActivityLabel(entry)
      if (name) names.add(name)
    }
    return Array.from(names).map((name) => {
      const template = templates.find((t) => t.name === name) || null
      const activityEntries = dayEntries.filter((entry) => (entry.template_name || getDayUseActivityLabel(entry)) === name)
      const closedReason = (() => {
        if (!template) return ''
        if ((template.closed_dates || []).includes(selectedDate)) return `closed on ${selectedDate}`
        const day = new Date(selectedDate + 'T00:00:00').getDay()
        const openDays = Array.isArray(template.operating_days) ? template.operating_days : [0,1,2,3,4,5,6]
        if (!openDays.includes(day)) return 'not open on this day'
        if (template.season_start && selectedDate < template.season_start) return `opens ${template.season_start}`
        if (template.season_end && selectedDate > template.season_end) return `closed since ${template.season_end}`
        return ''
      })()
      const slotLabels = Array.from(new Set([
        ...(Array.isArray(template?.usual_start_times) ? template.usual_start_times : []),
        ...activityEntries.map((entry) => entry.start_time || '')
      ]))
      // Configured, booked and one-off slots in a reliable timeline. An entry
      // without a time is shown under an explicit label instead of a blank
      // heading.
      const sortedSlotLabels = slotLabels.slice().sort((a, b) => {
        if (!a && !b) return 0
        if (!a) return 1
        if (!b) return -1
        return a.localeCompare(b)
      })
      return {
        name,
        template,
        closedReason,
        slots: sortedSlotLabels.map((label) => {
          const slotEntries = activityEntries.filter((entry) => (entry.start_time || '') === label)
          const booked = slotEntries.filter((entry) => normalizeDayUseStatus(entry.status) !== 'cancelled').reduce((s, entry) => s + Number(entry.adults || 0) + Number(entry.children || 0), 0)
          const effectiveMax = effectiveDayUseSessionLimit(template)
          const minimum = Number(template?.min_participants || 0)
          return {
            label,
            entries: slotEntries,
            booked,
            capacity: effectiveMax,
            remaining: effectiveMax > 0 ? Math.max(0, effectiveMax - booked) : 0,
            minimum,
            belowMinimum: minimum > 0 && booked > 0 && booked < minimum,
            needs: template?.resource_needs || []
          }
        })
      }
    })
  }, [dayEntries, templates, selectedDate])

  const guestListActivityOptions = useMemo(() => Array.from(new Set(dayEntries.map((entry) => entry.template_name || getDayUseActivityLabel(entry)))), [dayEntries])
  const activityFilterOptions = useMemo(() => {
    const names = new Set()
    for (const entry of entries) {
      const name = String(entry.template_name || getDayUseActivityLabel(entry) || '').trim()
      if (name) names.add(name)
    }
    for (const template of templates) {
      if (template.name) names.add(String(template.name).trim())
    }
    return Array.from(names).filter(Boolean).sort((a, b) => a.localeCompare(b))
  }, [entries, templates])
  const guestListSlotOptions = useMemo(() => {
    const scoped = guestListActivity ? dayEntries.filter((entry) => (entry.template_name || getDayUseActivityLabel(entry)) === guestListActivity) : dayEntries
    return Array.from(new Set(scoped.map((entry) => entry.start_time || '__any__')))
  }, [dayEntries, guestListActivity])
  const guestListEntries = useMemo(() => dayEntries.filter((entry) => {
    const status = normalizeDayUseStatus(entry.status)
    if (guestListStatus === 'active' && status === 'cancelled') return false
    if (guestListStatus === 'cancelled' && status !== 'cancelled') return false
    if (guestListActivity && (entry.template_name || getDayUseActivityLabel(entry)) !== guestListActivity) return false
    if (guestListSlot !== '') {
      const entrySlot = entry.start_time || '__any__'
      if (entrySlot !== guestListSlot) return false
    }
    return true
  }), [dayEntries, guestListActivity, guestListSlot, guestListStatus])
  const guestListActiveCount = dayEntries.filter((entry) => normalizeDayUseStatus(entry.status) !== 'cancelled').length
  const guestListCancelledCount = dayEntries.filter((entry) => normalizeDayUseStatus(entry.status) === 'cancelled').length

  const bookableBookings = useMemo(() => bookingOptions.filter((b) => {
    if (!b || (b.status !== 'confirmed' && b.status !== 'checked_in')) return false
    const query = bookingSearch.trim().toLowerCase()
    if (!query) return true
    return String(b.customer_name || b.guest_name || '').toLowerCase().includes(query) || String(b.booking_number || b.id || '').toLowerCase().includes(query)
  }), [bookingOptions, bookingSearch])
  const selectedBooking = useMemo(() => bookableBookings.find((b) => b.id === selectedBookingId) || null, [bookableBookings, selectedBookingId])

  // Remaining places for the currently selected activity and time slot.
  const slotRemaining = useMemo(() => {
    const template = form.template_key
      ? templates.find((t) => t.key === form.template_key)
      : (form.template_name ? templates.find((t) => t.name === form.template_name) : null)
    if (!template) return null
    const effectiveMax = effectiveDayUseSessionLimit(template)
    if (effectiveMax <= 0) return null
    const booked = dayEntries
      .filter((entry) => (entry.template_name || getDayUseActivityLabel(entry)) === template.name)
      .filter((entry) => (entry.start_time || '') === (form.start_time || ''))
      .filter((entry) => normalizeDayUseStatus(entry.status) !== 'cancelled')
      .reduce((s, entry) => s + Number(entry.adults || 0) + Number(entry.children || 0), 0)
    return { remaining: Math.max(0, effectiveMax - booked), capacity: effectiveMax, booked }
  }, [templates, form.template_key, form.template_name, form.start_time, dayEntries])
  const [configTemplates, setConfigTemplates] = useState(templates)
  const [configResources, setConfigResources] = useState(resources)
  const [templateDraft, setTemplateDraft] = useState(/** @type {DayUseTemplateDraftExpectedView} */ (emptyTemplateDraft()))
  const [closedDateDraft, setClosedDateDraft] = useState('')
  const [resourceDraft, setResourceDraft] = useState(emptyResourceDraft())
  const [configSaving, setConfigSaving] = useState(false)
  const [configError, setConfigError] = useState('')
  const [configSuccess, setConfigSuccess] = useState('')
  const [editingTemplateKey, setEditingTemplateKey] = useState('')
  const [usualTimeDraft, setUsualTimeDraft] = useState('')
  /** A page-level message that replaces native alert dialogs. */
  const [notice, setNotice] = useState(/** @type {{tone: 'error'|'success'|'info', message: string}|null} */ (null))
  /** A pending delete that still needs the operator's confirmation. */
  const [deleteRequest, setDeleteRequest] = useState(/** @type {{id: string, entry: DayUseEntryExpectedView|null, warning: string}|null} */ (null))
  /** The activity template waiting for a delete confirmation. */
  const [templateDeleteKey, setTemplateDeleteKey] = useState('')

  useEffect(() => {
    setConfigTemplates(templates)
  }, [templates])

  useEffect(() => {
    setConfigResources(resources)
  }, [resources])

  useEffect(() => {
    let active = true
    window.api.dayuse.getConfig()
      .then((result) => {
        // main's dayuse:getConfig returns a config projection or its empty fallback. This single expected-data view does not validate the IPC result.
        const config = /** @type {DayUseConfigReadExpectedView|null} */ (result)
        if (!active || !config) return
        setDayUseConfig({
          templates: config.templates || config.day_use_templates || [],
          resources: config.resources || config.day_use_resources || [],
          updated_at: config.updated_at || null
        })
      })
      .catch(() => {})
    return () => { active = false }
  }, [])

  const inventoryById = useMemo(
    () => Object.fromEntries((inventoryItems || []).map((item) => [item.id, item])),
    [inventoryItems]
  )
  const resourceByKey = useMemo(
    () => Object.fromEntries((resources || []).map((resource) => [resource.key, resource])),
    [resources]
  )

  const loadInventoryItems = () => {
    window.api.dayuse.getInventoryItems().then((data) => {
      // main's inventory handler forwards rows for this picker; this single expected-data view does not validate their fields.
      setInventoryItems(/** @type {DayUseInventoryItemExpectedView[]} */ (data || []))
    }).catch(() => setInventoryItems([]))
  }

  const load = async (silent = false) => {
    // A stale response from an earlier date must never replace the current
    // date's rows. Only the newest request is allowed to commit.
    const requestId = ++loadSequence.current
    if (!silent) {
      setLoading(true)
      setLoadError('')
    }
    try {
      const data = await window.api.dayuse.getAll(selectedDate, selectedDate)
      if (requestId !== loadSequence.current) return
      // main's dayuse:getAll forwards database rows without validating them; this single expected-data view matches fields consumed below.
      setEntries(/** @type {DayUseEntryExpectedView[]} */ (data || []))
      setLastLoadedAt(new Date().toLocaleTimeString())
      setLoadError('')
    } catch (err) {
      if (requestId !== loadSequence.current) return
      // Keep the last good rows visible; an empty list may never be presented
      // as if the day were genuinely empty when the read failed.
      setLoadError((/** @type {DayUseErrorMessageExpectedView} */ (err))?.message || 'Could not load Day Use entries for this date.')
    } finally {
      if (requestId === loadSequence.current) setLoading(false)
    }
  }

  useEffect(() => { load() }, [selectedDate])
  // Every unresolved booking charge is rebuilt from the durable markers, so a
  // reload never loses a problem and one entry never hides another.
  const refreshUnresolvedCharges = async () => {
    try {
      const rows = await window.api.dayuse.getPendingCharges?.() || []
      // main's getPendingDayUseCharges forwards the marker rows; this single expected-data view does not validate row fields.
      const pendingRows = /** @type {DayUsePendingChargeExpectedView[]} */ (Array.isArray(rows) ? rows : [])
      const list = pendingRows.map((row) => {
        const marker = String(row._booking_charge_state || '')
        const tender = String(row.payment_method || '')
        const state = resolveDayUseChargeState(marker, tender)
        const bookingNumber = String(row._booking_charge_booking_number || '')
        const chargePosted = marker === 'posted' ? true : marker === 'failed' ? false : null
        return {
          entryId: String(row.id || ''),
          bookingId: String(row._booking_charge_booking_id || ''),
          bookingNumber,
          total: Number(row._booking_charge_total || row.total || 0),
          activityName: String(row.template_name || ''),
          guestName: String(row.guest_name || ''),
          date: String(row.date || ''),
          previousPaymentMethod: String(row._booking_charge_previous_method || ''),
          bookingUpdatedAt: String(row._booking_charge_expected_updated_at || ''),
          intent: row._booking_charge_intent || null,
          queuedChargeId: String(row._booking_charge_queued_charge_id || ''),
          chargePosted,
          state,
          message: state === 'unresolved-posted'
            ? `Charge posted to booking ${bookingNumber || 'unknown'}, but the Day Use entry still shows ${CHARGE_TO_BOOKING_PENDING_PAYMENT}. Use “Fix entry”; it flips the entry only and will not post the charge again.`
            : state === 'unresolved-queued'
              ? `The booking charge for ${bookingNumber || 'unknown'} is queued on this computer and has not posted yet. The money is still outstanding at the desk: do not take a second payment and do not add the charge by hand. It posts automatically when the connection returns.`
              : state === 'unresolved-unknown'
                ? `The connection ended before the charge for booking ${bookingNumber || 'unknown'} could be confirmed. It may have posted. Check Bookings → Charges before collecting anything; keep this entry pending and use the saved operation to retry.`
              : state === 'unresolved-failed'
                ? `The booking charge did not post. Check Bookings → Charges for booking ${bookingNumber || 'unknown'} before retrying; retry uses the same reference and will not post a second charge. Do not add the Day Use charge by hand.`
                : `This entry is waiting for a booking charge. Check Bookings → Charges for booking ${bookingNumber || 'unknown'} before retrying. Retry uses the same reference and will not post a second charge. Do not add the Day Use charge by hand.`
        }
      }).filter((row) => row.entryId && row.state !== 'resolved')
      setUnresolvedCharges(list)
    } catch {
      // Leave the current list alone; a failed read must not hide a problem.
    }
  }
  useEffect(() => { refreshUnresolvedCharges() }, [selectedDate])
  useEffect(() => {
    if (!chargeToBooking) return
    window.api.bookings.getAll().then((rows) => setBookingOptions(Array.isArray(rows) ? rows : [])).catch(() => setBookingOptions([]))
  }, [chargeToBooking])
  useEffect(() => { loadInventoryItems() }, [])
  useEffect(() => {
    const unsubscribe = window.api.sync.onStatusChanged(() => {
      load(true)
      loadInventoryItems()
    })
    // React types a cleanup callback as void; preserve ipcRenderer.off's actual return at runtime.
    return /** @type {() => void} */ (() => unsubscribe?.())
  }, [selectedDate])

  /** @param {keyof DayUseFormExpectedView} field @param {string|boolean|DayUseExtraExpectedView[]|DayUseTemplateConfigExpectedView} value */
  /**
   * @template {keyof DayUseFormExpectedView} K
   * @param {K} field
   * @param {DayUseFormExpectedView[K]} value
   */
  const set = (field, value) => setForm((prev) => ({ ...prev, [field]: value }))

  const adults = Math.max(0, Number(form.adults) || 0)
  const children = Math.max(0, Number(form.children) || 0)

  // Rule warnings are advisory by design, but the operator must acknowledge
  // them explicitly. The acknowledgement is tied to this exact activity,
  // date and party size so a later edit cannot silently reuse it.
  const formRuleCheck = useMemo(() => {
    const template = form.template_key
      ? templates.find((t) => t.key === form.template_key)
      : (form.template_name ? findDayUseActivityByName(templates, form.template_name) : null)
    return evaluateDayUseRules(template || {}, { date: form.date, adults, children })
  }, [templates, form.template_key, form.template_name, form.date, adults, children])
  const ruleSignature = `${form.template_key}|${form.template_name}|${form.date}|${adults}|${children}`
  const ruleWarningsAccepted = acceptedRuleSignature === ruleSignature && formRuleCheck.warnings.length > 0
  const normalizedPricingMode = normalizeDayUsePricingMode(form.pricing_mode)
  const durationHours = Math.max(0, Number(form.duration_hours) || 0)
  const normalizedExtras = (form.extras || []).map((entry) => ({
    ...entry,
    quantity: Number(entry.quantity) || 0,
    unit_price: Number(entry.unit_price) || 0
  }))
  const baseTotal = computeDayUseBaseTotal({
    adults,
    children,
    fee_per_adult: form.fee_per_adult,
    fee_per_child: form.fee_per_child,
    flat_fee: form.flat_fee,
    hourly_rate: form.hourly_rate,
    duration_hours: durationHours,
    package_fee: form.package_fee,
    pricing_mode: normalizedPricingMode
  })
  const extrasTotal = normalizedExtras.reduce((sum, entry) => sum + (entry.quantity * entry.unit_price), 0)
  const previewTotal = baseTotal + extrasTotal
  const depositAmount = Math.min(Math.max(0, Number(form.deposit_amount) || 0), previewTotal)
  const previewBalance = Math.max(0, previewTotal - depositAmount)
  const endTime = computeDayUseEndTime(form.start_time, durationHours)

  const resourceConflict = useMemo(() => {
    const targetResource = form.resource_key || form.resource_name
    if (!targetResource || !form.date) return null
    return findDayUseResourceConflict(
      entries.filter((entry) => entry?.date === form.date),
      {
        date: form.date,
        resource_key: form.resource_key,
        resource_name: form.resource_name,
        start_time: form.start_time,
        duration_hours: durationHours
      }
    )
  }, [durationHours, entries, form.date, form.resource_key, form.resource_name, form.start_time])

  const totalAdults = dayEntries.filter((entry) => normalizeDayUseStatus(entry.status) !== 'cancelled').reduce((sum, entry) => sum + Number(entry.adults || 0), 0)
  const totalChildren = dayEntries.filter((entry) => normalizeDayUseStatus(entry.status) !== 'cancelled').reduce((sum, entry) => sum + Number(entry.children || 0), 0)
  // A posted booking charge is collected by the booking ledger. Counting its
  // face value here as well would report the same money twice.
  const totalRevenue = dayEntries
    .filter((entry) => normalizeDayUseStatus(entry.status) !== 'cancelled')
    .filter((entry) => !isDayUseChargedToBooking(entry))
    .reduce((sum, entry) => sum + Number(entry.total || 0), 0)
  const totalExtrasSold = dayEntries.filter((entry) => normalizeDayUseStatus(entry.status) !== 'cancelled').reduce((sum, entry) => sum + ((entry.extras || []).length), 0)
  const totalOutstanding = dayEntries
    .filter((entry) => normalizeDayUseStatus(entry.status) !== 'cancelled')
    .filter((entry) => !isDayUseChargedToBooking(entry))
    .reduce((sum, entry) => sum + Number(entry.balance_due || 0), 0)
  const activityStats = useMemo(() => {
    const groups = new Map()
    for (const entry of entries) {
      if (normalizeDayUseStatus(entry.status) === 'cancelled') continue
      const key = entry.template_name || getDayUseActivityLabel(entry)
      const current = groups.get(key) || { label: key, count: 0, revenue: 0 }
      current.count += 1
      if (!isDayUseChargedToBooking(entry)) current.revenue += Number(entry.total || 0)
      groups.set(key, current)
    }
    return Array.from(groups.values()).sort((a, b) => b.revenue - a.revenue)
  }, [entries])

  const filteredEntries = useMemo(() => {
    const query = search.trim().toLowerCase()
    return entries.filter((entry) => {
      const matchesQuery = !query || [
        entry.guest_name,
        entry.phone,
        entry.template_name,
        entry.activity_type,
        entry.resource_name,
        summarizeDayUseExtras(entry.extras)
      ].filter(Boolean).join(' ').toLowerCase().includes(query)
      const matchesStatus = statusFilter === 'all' || normalizeDayUseStatus(entry.status) === statusFilter
      // The filter lists activity display names ("Kayaking"), not the legacy
      // activity_type bucket ("facility"). Compare the same identity the
      // operator sees, otherwise selecting an activity hides its own guests.
      const entryActivityName = String(entry.template_name || getDayUseActivityLabel(entry) || '').trim().toLowerCase()
      const matchesActivity = activityFilter === 'all' ||
        entryActivityName === activityFilter.trim().toLowerCase() ||
        getDayUseActivityIdentity(entry) === activityFilter
      const matchesResource = resourceFilter === 'all' || (resourceFilter === 'none'
        ? !String(entry.resource_name || '').trim()
        : [entry.resource_key, entry.resource_name].map((value) => String(value || '').trim()).includes(resourceFilter))
      const matchesBalance = balanceFilter === 'all' || (balanceFilter === 'open'
        ? Number(entry.balance_due || 0) > 0
        : Number(entry.balance_due || 0) <= 0)
      return matchesQuery && matchesStatus && matchesActivity && matchesResource && matchesBalance
    })
  }, [activityFilter, balanceFilter, entries, resourceFilter, search, statusFilter])

  const openCreate = () => {
    // This action is invoked by an element click; the active control is used
    // only for its existing focus restoration path.
    entryDialogInvokerRef.current = typeof document !== 'undefined' ? /** @type {HTMLElement|null} */ (document.activeElement) : null
    const nextForm = buildFormFromTemplate(settings, defaultTemplate)
    nextForm.date = selectedDate || nextForm.date
    nextForm.intent_id = createDayUseIntentId()
    setForm(nextForm)
    setError('')
    // An unresolved booking charge is never cleared by opening a new entry;
    // it stays visible until it is resolved.
    setCapacityUnverified(false)
    setAcceptedRuleSignature('')
    setGroupMode(false)
    setGroupName('')
    setChargeToBooking(false)
    setSelectedBookingId('')
    setShowForm(true)
  }

  useEffect(() => {
    if (!showForm && entryDialogInvokerRef.current && typeof entryDialogInvokerRef.current.focus === 'function') {
      entryDialogInvokerRef.current.focus()
      entryDialogInvokerRef.current = null
    }
  }, [showForm])

  /** Open an existing entry for editing; a stored "Group: <name>" line is
   * stripped back into the group field. */

  /** Fields the operator has typed that a saved-activity selection must not
   * overwrite. Only the activity identity, rules, pricing and bundled extras
   * come from the template. */
  /** @type {Array<keyof DayUseFormExpectedView>} */
  const ACTIVITY_FORM_PRESERVED_KEYS = [
    'date', 'guest_name', 'phone', 'notes', 'service_notes', 'payment_method',
    'adults', 'children', 'deposit_amount', 'start_time',
    'resource_key', 'resource_name', 'resource_type'
  ]

  /**
   * Apply a saved activity to the form. One function owns key, name, rules,
   * pricing, inclusions and bundled extras, so the entry cannot mix the price
   * of one activity with the rules of another.
   * @param {Record<string, unknown>} prev
   * @param {Record<string, unknown>} template
   */
  /** @param {DayUseFormExpectedView} prev @param {DayUseTemplateConfigExpectedView} template @param {string} [nameOverride] @returns {DayUseFormExpectedView} */
  function applySavedActivity(prev, template, nameOverride = '') {
    const normalized = normalizeDayUseTemplate(template)
    const next = { ...prev }
    for (const key of ACTIVITY_FORM_PRESERVED_KEYS) {
      // These selected keys are known form fields; keep the indexed copy
      // without widening the complete form object to an open record.
      /** @type {Record<string, unknown>} */ (next)[key] = prev[key]
    }
    next.template_key = normalized.key
    next.template_name = nameOverride || normalized.name
    next.activity_type = normalized.activity_type
    next.includes_pool = normalized.includes_pool === true
    next.includes_facility_access = normalized.includes_facility_access !== false
    next.includes_braai = normalized.includes_braai === true
    next.pricing_mode = normalized.pricing_mode
    next.fee_per_adult = String(normalized.fee_per_adult ?? 0)
    next.fee_per_child = String(normalized.fee_per_child ?? 0)
    next.flat_fee = String(normalized.flat_fee ?? 0)
    next.hourly_rate = String(normalized.hourly_rate ?? 0)
    next.duration_hours = String(normalized.default_duration_hours ?? 0)
    next.package_name = normalized.package_name || ''
    next.package_fee = String(normalized.package_fee ?? 0)
    // The same shared normalizer produces these expected UI fields; upstream
    // IPC/cache input remains unvalidated.
    next.extras = (normalized.bundled_extras || []).map((extra) => createExtraDraft(extra))
    next.activity_rules = normalized
    return next
  }

  /**
   * Clear the saved-activity selection without destroying the operator's typed
   * name. A one-off name must not inherit a saved activity's chargeable extras,
   * rules or identity, but the text itself is theirs.
   * @param {DayUseFormExpectedView} prev
   * @param {{clearPricing?: boolean}} [options]
   * @returns {DayUseFormExpectedView}
   */
  function clearActivitySelection(prev, options = {}) {
    const next = ({
      ...prev,
      template_key: '',
      template_name: prev.template_name || '',
      activity_rules: null,
      extras: []
    })
    if (options.clearPricing === true) {
      next.fee_per_adult = '0'
      next.fee_per_child = '0'
      next.flat_fee = '0'
      next.hourly_rate = '0'
      next.package_name = ''
      next.package_fee = '0'
      next.duration_hours = '0'
      next.pricing_mode = 'per_person'
    }
    return next
  }

  /** @param {string} templateKey */
  const handleTemplateChange = (templateKey) => {
    if (!templateKey) {
      setForm((prev) => clearActivitySelection({
        ...prev,
        date: prev.date || selectedDate || today()
      }, { clearPricing: true }))
      return
    }
    const template = templates.find((entry) => entry.key === templateKey) || defaultTemplate
    setForm((prev) => applySavedActivity({
      ...prev,
      date: prev.date || selectedDate || today()
    }, template))
  }

  /** @param {string} value */
  const handleActivityNameChange = (value) => {
    const typed = String(value || '')
    const nextName = typed.trim()
    const matchingTemplate = nextName
      ? templates.find((entry) => String(entry.name || '').trim().toLowerCase() === nextName.toLowerCase())
      : null
    setForm((prev) => matchingTemplate
      ? applySavedActivity(prev, matchingTemplate, typed)
      : clearActivitySelection({ ...prev, template_name: typed }))
  }

  /**
   * Post or recover a Day Use booking charge. The flow is deliberately split
   * so a posted charge is never re-posted and a failed entry update is
   * reported as such.
   */
  /** @param {import('../../../shared/dayUseCharge.js').DayUseChargeRequest} request */
  const runDayUseCharge = async (request) => {
    const outcome = await postDayUseCharge(request, {
      addCharge: (bookingId, data) => window.api.charges.add(bookingId, data),
      updatePaymentMethod: (entryId, method) => window.api.dayuse.updatePaymentMethod(entryId, method),
      markOutcome: (entryId, options) => window.api.dayuse.markChargeOutcome(entryId, options)
    })
    if (outcome.status === 'posted') {
      setError('')
    } else {
      // Show the failure immediately, even if the marker write was best-effort
      // or the pending-charge read is temporarily unavailable.
      const chargePosted = outcome.chargePosted === true
      const failedState = outcome.status === 'queued'
        ? 'unresolved-queued'
        : chargePosted
          ? 'unresolved-posted'
          : outcome.status === 'charge-unknown'
            ? 'unresolved-unknown'
            : 'unresolved-failed'
      if (outcome.status === 'queued') {
        // The charge is in the offline queue, not in the ledger. Record the
        // queued reference so the entry tender is flipped by a dependent
        // queue operation after the charge actually posts.
        try {
          await window.api.dayuse.confirmQueuedCharge?.(request.entryId, {
            queuedChargeId: outcome.queuedChargeId,
            bookingId: request.bookingId,
            bookingNumber: request.bookingNumber,
            total: request.total,
            guestName: request.guestName,
            date: request.date,
            activityName: request.activityName
          })
        } catch (err) {
          setError((/** @type {DayUseErrorMessageExpectedView} */ (err))?.message || outcome.message)
        }
      }
      setUnresolvedCharges((prev) => [
        {
          entryId: request.entryId,
          bookingId: request.bookingId,
          bookingNumber: request.bookingNumber,
          total: Number(request.total || 0),
          activityName: request.activityName || '',
          guestName: request.guestName || '',
          date: request.date || '',
          previousPaymentMethod: request.previousPaymentMethod || '',
          chargePosted,
          state: failedState,
          message: outcome.message
        },
        ...prev.filter((charge) => charge.entryId !== request.entryId)
      ])
    }
    await refreshUnresolvedCharges()
    load()
    return outcome
  }

  /** Retry one unresolved charge. A posted charge is never posted again. */
  /** @param {DayUseUnresolvedChargeExpectedView|null|undefined} charge */
  const retryUnresolvedCharge = async (charge) => {
    if (!charge) return
    if (charge.state === 'unresolved-queued') {
      // The charge is already in the offline queue. Retrying would enqueue a
      // second operation for the same amount.
      setError('This charge is already queued on this computer and will post when the connection returns. Do not take a second payment.')
      return
    }
    await runDayUseCharge({
      entryId: charge.entryId,
      bookingId: charge.bookingId,
      bookingNumber: charge.bookingNumber,
      total: charge.total,
      activityName: charge.activityName,
      guestName: charge.guestName,
      date: charge.date,
      previousPaymentMethod: charge.previousPaymentMethod,
      bookingUpdatedAt: charge.bookingUpdatedAt || null,
      intent: charge.intent || null,
      chargePosted: charge.chargePosted
    })
  }

  /**
   * Fix an entry whose charge already posted: flip the entry marker only.
   * The charge is never posted again.
   */
  /** @param {DayUseUnresolvedChargeExpectedView|null|undefined} charge */
  const fixUnresolvedEntry = async (charge) => {
    if (!charge) return
    try {
      await window.api.dayuse.updatePaymentMethod(charge.entryId, CHARGE_TO_BOOKING_PAYMENT)
      await window.api.dayuse.markChargeOutcome(charge.entryId, {
        bookingNumber: charge.bookingNumber,
        bookingId: charge.bookingId,
        total: charge.total,
        state: 'posted',
        tenderUpdated: true
      }).catch(() => {})
      setError('')
    } catch (err) {
      setError((/** @type {DayUseErrorMessageExpectedView} */ (err))?.message || 'Could not update the Day Use entry.')
    }
    await refreshUnresolvedCharges()
    load()
  }

  /**
   * Clear a charge that never posted. The operator must pick a real tender and
   * confirm that Bookings → Charges was checked, so the recovery path cannot
   * invent a payment or create a second charge.
   */
  /** @param {DayUseUnresolvedChargeExpectedView|null|undefined} charge */
  const clearUnresolvedCharge = (charge) => {
    if (!charge || charge.chargePosted === true) return
    if (charge.state === 'unresolved-queued' || charge.state === 'unresolved-unknown') {
      setError('This charge is queued or uncertain. Check Bookings → Charges and reconcile the same operation before changing its tender.')
      return
    }
    const previous = String(charge.previousPaymentMethod || '').trim()
    setChargeDialog({
      kind: 'clear-pending',
      charge,
      tender: PAYMENT_METHODS.includes(previous) ? previous : 'Cash',
      confirmed: false
    })
  }

  /**
   * Remove the link to a booking charge the operator has voided. The link is
   * only removed after the void is confirmed and a real tender is chosen.
   */
  /** @param {DayUseUnresolvedChargeExpectedView|null|undefined} charge */
  const clearVoidedChargeLink = (charge) => {
    if (!charge || charge.chargePosted !== true) return
    const previous = String(charge.previousPaymentMethod || '').trim()
    setChargeDialog({
      kind: 'clear-voided',
      charge,
      tender: PAYMENT_METHODS.includes(previous) ? previous : 'Cash',
      confirmed: false
    })
  }

  // The original device may have lost its local marker. Ask the server's
  // financial receipt before deciding whether this charge posted or was voided.
  /** @param {DayUseUnresolvedChargeExpectedView|null|undefined} charge */
  const checkUnresolvedCharge = async (charge) => {
    if (!charge || chargeActionBusy) return
    setChargeActionBusy(true)
    try {
      const status = /** @type {DayUseBillingStatusExpectedView} */ (await window.api.dayuse.getBillingStatus(charge.entryId))
      if (status?.state === 'posted') {
        await window.api.dayuse.markChargeOutcome(charge.entryId, {
          state: 'posted', tenderUpdated: false, bookingId: status.booking_id,
          bookingNumber: status.booking_id, total: status.entry_total
        })
        setError('The room charge was found. Use “Fix entry” to update the visit; do not add another charge.')
        await refreshUnresolvedCharges()
      } else if (status?.state === 'voided') {
        clearVoidedChargeLink({ ...charge, chargePosted: true })
      } else if (status?.state === 'unknown') {
        const previous = String(charge.previousPaymentMethod || '').trim()
        setChargeDialog({ kind: 'clear-pending', charge, tender: PAYMENT_METHODS.includes(previous) ? previous : 'Cash', confirmed: false })
      } else if (status?.state === 'standalone' && status?.resolution) {
        setError('This room charge was already resolved. Check Sync for any remaining queued work.')
        await refreshUnresolvedCharges()
        await load()
      } else {
        setError('The charge needs review in Bookings and Sync before it can be changed.')
      }
    } catch (error) {
      setError((/** @type {DayUseErrorMessageExpectedView} */ (error))?.message || 'Could not check the room charge. Keep the entry pending and try again.')
    } finally {
      setChargeActionBusy(false)
    }
  }

  const confirmChargeDialog = async () => {
    if (!chargeDialog || chargeActionBusy) return
    const { kind, charge, tender, confirmed } = chargeDialog
    if (!confirmed) {
      setError(kind === 'clear-voided'
        ? 'Confirm that the booking charge was voided before clearing the link.'
        : 'Confirm that you checked Bookings → Charges before clearing the pending charge.')
      return
    }
    if (!tender || !PAYMENT_METHODS.includes(tender)) {
      setError('Choose the real tender for this entry.')
      return
    }
    setChargeActionBusy(true)
    setError('')
    try {
      const result = /** @type {DayUseActionResultExpectedView} */ (await window.api.dayuse.resolveBookingCharge(charge.entryId, tender))
      if (!result?.success) {
        setError(result?.error || (kind === 'clear-voided' ? 'Could not clear the charge link.' : 'Could not clear the pending charge.'))
        return
      }
      setChargeDialog(null)
      await refreshUnresolvedCharges()
      load()
    } catch (error) {
      setError((/** @type {DayUseErrorMessageExpectedView} */ (error))?.message || 'Could not verify and resolve the room charge. Keep the original entry pending and try again.')
    } finally {
      setChargeActionBusy(false)
    }
  }

  /** @param {string} resourceKey */
  const handleResourceChange = (resourceKey) => {
    const resource = resourceByKey[resourceKey] || null
    setForm((prev) => ({
      ...prev,
      resource_key: resourceKey,
      resource_name: resource?.name || '',
      resource_type: resource?.type || ''
    }))
  }

  const addExtra = () => setForm((prev) => ({ ...prev, extras: [...prev.extras, createExtraDraft()] }))

  /** @param {string} extraId @param {Partial<DayUseExtraDraftExpectedView>} patch */
  const updateExtra = (extraId, patch) => {
    setForm((prev) => ({
      ...prev,
      extras: prev.extras.map((entry) => {
        if (entry.id !== extraId) return entry
        const next = { ...entry, ...patch }
        if (Object.prototype.hasOwnProperty.call(patch, 'inventory_item_id')) {
          const inventory = inventoryById[/** @type {string} */ (patch.inventory_item_id)] || null
          next.name = inventory?.name || entry.name
          next.unit_price = inventory?.selling_price != null && inventory?.selling_price !== ''
            ? String(inventory.selling_price)
            : entry.unit_price
          next.unit = inventory?.unit || ''
        }
        return next
      })
    }))
  }

  /** @param {string} extraId */
  const removeExtra = (extraId) => {
    setForm((prev) => ({ ...prev, extras: prev.extras.filter((entry) => entry.id !== extraId) }))
  }

  /** @param {string} extraId @param {Partial<DayUseExtraDraftExpectedView>} patch */
  const updateTemplateBundleExtra = (extraId, patch) => {
    setTemplateDraft((prev) => ({
      ...prev,
      bundled_extras: (prev.bundled_extras || []).map((entry) => {
        if (entry.id !== extraId) return entry
        const next = { ...entry, ...patch }
        if (Object.prototype.hasOwnProperty.call(patch, 'inventory_item_id')) {
          const inventory = inventoryById[/** @type {string} */ (patch.inventory_item_id)] || null
          next.name = inventory?.name || entry.name
          next.unit_price = inventory?.selling_price != null && inventory?.selling_price !== ''
            ? String(inventory.selling_price)
            : entry.unit_price
          next.unit = inventory?.unit || ''
        }
        return next
      })
    }))
  }

  /** @param {DayUseTemplateConfigExpectedView[]} nextTemplates @param {{key: string, name: string, type: string, notes: string}[]} nextResources */
  const persistConfiguration = async (nextTemplates, nextResources) => {
    setConfigSaving(true)
    setConfigError('')
    setConfigSuccess('')
    try {
      const payload = {
        templates: nextTemplates.map((template) => normalizeDayUseTemplate({
          ...template,
          bundled_extras: (template.bundled_extras || []).map((extra) => normalizeDayUseExtraPreset(extra))
        })),
        resources: nextResources.map((resource) => normalizeDayUseResource(resource)),
        // Optimistic revision: the save must not silently overwrite a change
        // made on another terminal. The draft stays on this screen on conflict.
        expected_updated_at: dayUseConfig.updated_at || null
      }
      const saved = await window.api.dayuse.saveConfig(payload)
      // `dayuse:saveConfig` returns `{data, meta}`. Reading `saved.templates`
      // directly emptied the visible lists after a successful save.
      const { config: savedConfig, warnings } = resolveDayUseConfigSaveResult(saved)
      // The shared save-result helper selects the main handler's data member; its RPC contents are still expected data, not validated here.
      const config = /** @type {DayUseConfigExpectedView|null} */ (savedConfig)
      if (!config) throw new Error('The server did not return the saved Day Use setup. Reload Activity Setup before trying again.')
      /** @type {DayUseConfigExpectedView} */
      const confirmed = {
        templates: config.templates || [],
        resources: config.resources || [],
        updated_at: config.updated_at || null
      }
      setDayUseConfig(confirmed)
      setConfigSuccess(['Day Use setup saved.', ...warnings].join(' '))
      setTemplateDraft(emptyTemplateDraft())
      setResourceDraft(emptyResourceDraft())
      setEditingTemplateKey('')
      return true
    } catch (err) {
      setConfigError((/** @type {DayUseErrorMessageExpectedView} */ (err))?.message || 'Could not save Day Use setup.')
      return false
    } finally {
      setConfigSaving(false)
    }
  }

  const addTemplate = async () => {
    // The draft's open days are always populated, so validation now tests the
    // real operator choice instead of a missing field.
    const validation = validateDayUseActivityDraft(templateDraft, { templates: configTemplates, excludeKey: editingTemplateKey || undefined })
    if (validation.errors.length > 0) { setConfigError(validation.errors[0]); return }
    if ((templateDraft.season_start && templateDraft.season_end && templateDraft.season_start > templateDraft.season_end)) {
      setConfigError('Season start must be on or before season end.')
      return
    }
    const key = editingTemplateKey || templateDraft.key || slugifyTemplateFallback(templateDraft.name)
    if (!key) { setConfigError('Activity name must contain letters or numbers.'); return }
    // normalizeDayUseTemplate's implementation returns normalized string pricing fields; its input is intentionally broad for legacy data.
    const normalized = normalizeDayUseTemplate({
      ...templateDraft,
      key,
      capacity_per_slot: Number(templateDraft.capacity_per_slot || 0),
      min_participants: Number(templateDraft.min_participants || 0),
      max_participants: Number(templateDraft.max_participants || 0),
      min_age: Number(templateDraft.min_age || 0),
      operating_days: templateDraft.operating_days || [],
      usual_start_times: templateDraft.usual_start_times || [],
      closed_dates: templateDraft.closed_dates || [],
      resource_needs: (templateDraft.resource_needs || []).filter((need) => need.resource_key && need.resource_name),
      bundled_extras: (templateDraft.bundled_extras || []).map((extra) => normalizeDayUseExtraPreset(extra))
    })
    const nextTemplates = editingTemplateKey
      ? configTemplates.map((template) => template.key === editingTemplateKey ? normalized : template)
      : [...configTemplates, normalized]
    await persistConfiguration(nextTemplates, configResources)
  }

  /** @param {DayUseTemplateConfigExpectedView} template */
  const startEditTemplate = (template) => {
    setEditingTemplateKey(template.key)
    setTemplateDraft(emptyTemplateDraft(template))
    setConfigError('')
    setConfigSuccess('')
    setUsualTimeDraft('')
  }

  const cancelEditTemplate = () => {
    setEditingTemplateKey('')
    setTemplateDraft(emptyTemplateDraft())
    setConfigError('')
    setUsualTimeDraft('')
  }

  /** @param {DayUseTemplateConfigExpectedView} template */
  const toggleTemplateArchived = async (template) => {
    const nextTemplates = configTemplates.map((entry) => entry.key === template.key
      ? normalizeDayUseTemplate({ ...entry, archived: entry.archived !== true })
      : entry)
    await persistConfiguration(nextTemplates, configResources)
  }

  /** @param {string} templateKey */
  const removeTemplate = (templateKey) => {
    // A destructive action still needs a confirmation, but it must not
    // interrupt the workflow with a native dialog.
    setTemplateDeleteKey(templateKey)
  }

  /** @param {string} templateKey */
  const confirmRemoveTemplate = async (templateKey) => {
    setTemplateDeleteKey('')
    const nextTemplates = configTemplates.filter((template) => template.key !== templateKey)
    await persistConfiguration(nextTemplates, configResources)
  }

  const addResource = async () => {
    if (!resourceDraft.name.trim()) {
      setConfigError('Resource name is required.')
      return
    }
    const nextResources = [...configResources, normalizeDayUseResource(resourceDraft)]
    await persistConfiguration(configTemplates, nextResources)
  }

  /** @param {string} resourceKey */
  const removeResource = async (resourceKey) => {
    const nextResources = configResources.filter((resource) => resource.key !== resourceKey)
    await persistConfiguration(configTemplates, nextResources)
  }

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const handleSave = async (event) => {
    event.preventDefault()
    if (!form.guest_name.trim()) { setError('Guest name is required'); return }
    if (!form.date) { setError('Date is required'); return }
    if (adults < 1) { setError('At least 1 adult is required'); return }
    if (form.payment_method === CHARGE_TO_BOOKING_PAYMENT && !selectedBooking) { setError('Select a booking to charge this to.'); return }
    if (form.payment_method === CHARGE_TO_BOOKING_PAYMENT && depositAmount > 0) {
      setError('Remove the deposit before charging this entry to a booking. A desk deposit and a booking charge would collect the same money twice. Refund or transfer the deposit first.')
      return
    }
    // Resolve the saved activity so its rules (closed days, season, minimum
    // age, minimum/maximum/capacity) are enforced against the real template.
    const selectedTemplate = form.template_key ? templates.find((t) => t.key === form.template_key) : (form.template_name ? findDayUseActivityByName(templates, form.template_name) : null)
    const ruleCheck = formRuleCheck
    if (ruleCheck.errors.length > 0) { setError(ruleCheck.errors[0]); return }
    if (ruleCheck.warnings.length > 0 && !ruleWarningsAccepted) {
      setError('Review and accept the activity warning before saving this party.')
      return
    }
    if (resourceConflict && form.date === selectedDate) {
      setError(`Resource conflict: ${resourceConflict.resource_name || form.resource_name} is already booked for that time slot.`)
      return
    }
    for (const extra of normalizedExtras) {
      if (!(extra.quantity > 0)) continue
      if (!extra.inventory_item_id && !String(extra.name || '').trim()) {
        setError('Each extra needs an item name.')
        return
      }
    }
    setSaving(true)
    setError('')
    try {
      const result = /** @type {DayUseAddResultExpectedView} */ (await window.api.dayuse.add({
        ...form,
        // An add must never carry an old entry id.
        id: undefined,
        activity_type: normalizeDayUseActivityTypeForStorage(form.activity_type, form),
        adults,
        children,
        fee_per_adult: Number(form.fee_per_adult || 0),
        fee_per_child: Number(form.fee_per_child || 0),
        flat_fee: Number(form.flat_fee || 0),
        hourly_rate: Number(form.hourly_rate || 0),
        duration_hours: durationHours,
        package_fee: Number(form.package_fee || 0),
        deposit_amount: depositAmount,
        status: normalizeDayUseStatus(form.status),
        pricing_mode: normalizedPricingMode,
        end_time: endTime || null,
        // Group fast entry keeps one row; the group name is the first notes line.
        notes: (groupMode && groupName.trim() ? `Group: ${groupName.trim()}\n` : '') + (form.notes || ''),
        // Fallback rule snapshot; the main process prefers its cached template.
        activity_rules: selectedTemplate || form.activity_rules || null,
        // Explicit, non-financial acknowledgement of advisory rules (minimum
        // party size, minimum age) for this exact party.
        rule_exceptions_accepted: ruleWarningsAccepted,
        payment_method: chargeToBooking ? CHARGE_TO_BOOKING_PENDING_PAYMENT : (form.payment_method || 'cash'),
        extras: normalizedExtras
          .filter((entry) => entry.quantity > 0 && (entry.inventory_item_id || String(entry.name || '').trim()))
          .map((entry) => ({
            inventory_item_id: entry.inventory_item_id || null,
            name: String(entry.name || '').trim(),
            quantity: entry.quantity,
            unit_price: entry.unit_price,
            unit: entry.unit || null
          }))
      }))
      setCapacityUnverified(!!result?.capacityUnverified)
      if (result?.deleted === true) {
        setShowForm(false)
        if (form.date === selectedDate) await load()
        loadInventoryItems()
        setError('This saved Day Use entry was already deleted. It was not restored or charged. Review Sync and the booking ledger before creating a new entry.')
        return
      }
      // Charge to booking happens after the entry exists, so a failed charge
      // never leaves a charge without its entry.
      if (form.payment_method === CHARGE_TO_BOOKING_PAYMENT && selectedBooking && result?.id) {
        const activityName = form.template_name || getDayUseActivityLabel({ activity_type: form.activity_type })
        const bookingNumber = selectedBooking.booking_number || selectedBooking.id
        // The authoritative total comes from the main process (the database
        // result online); the renderer preview is only a fallback.
        const chargeTotal = Number(result?.total ?? previewTotal)
        await runDayUseCharge({
          entryId: result.id,
          bookingId: selectedBooking.id,
          bookingNumber,
          total: chargeTotal,
          activityName,
          date: form.date,
          guestName: form.guest_name,
          previousPaymentMethod: String(form.payment_method || '').trim() || 'Cash',
          // Pin the booking revision so a retry reuses the same payload.
          bookingUpdatedAt: selectedBooking.updated_at || null,
          chargePosted: false
        })
      }
      setShowForm(false)
      if (form.date === selectedDate) load()
      loadInventoryItems()
    } catch (err) {
      setError((/** @type {DayUseErrorMessageExpectedView} */ (err))?.message || 'Failed to save entry')
    } finally {
      setSaving(false)
    }
  }

  /**
   * The unresolved charge for one entry, or null when nothing is outstanding.
   *
   * A posted marker on an entry that already carries the posted tender is
   * resolved: the charge exists and the entry says so, so normal status and
   * settlement are allowed and no chip is shown.
   */
  /** @param {DayUseEntryExpectedView|null|undefined} entry @returns {DayUseUnresolvedChargeExpectedView|null} */
  const unresolvedChargeFor = (entry) => {
    if (!entry) return null
    const known = unresolvedCharges.find((charge) => charge.entryId === entry.id)
    if (known) return known
    const marker = String(entry._booking_charge_state || '')
    const state = resolveDayUseChargeState(marker, entry.payment_method)
    if (state === 'resolved') return null
    const bookingNumber = String(entry._booking_charge_booking_number || '')
    const chargePosted = marker === 'posted' ? true : marker === 'failed' ? false : null
    return {
      entryId: entry.id,
      bookingId: String(entry._booking_charge_booking_id || ''),
      bookingNumber,
      total: Number(entry._booking_charge_total || entry.total || 0),
      activityName: String(entry.template_name || ''),
      guestName: String(entry.guest_name || ''),
      date: String(entry.date || ''),
      previousPaymentMethod: String(entry._booking_charge_previous_method || ''),
      bookingUpdatedAt: String(entry._booking_charge_expected_updated_at || ''),
      intent: entry._booking_charge_intent || null,
      queuedChargeId: String(entry._booking_charge_queued_charge_id || ''),
      chargePosted,
      state,
      message: state === 'unresolved-posted'
        ? `Charge posted to booking ${bookingNumber || 'unknown'}, but the Day Use entry still shows ${CHARGE_TO_BOOKING_PENDING_PAYMENT}. Use “Fix entry”; it flips the entry only and will not post the charge again.`
        : state === 'unresolved-queued'
          ? `The booking charge for ${bookingNumber || 'unknown'} is queued on this computer and has not posted yet. The money is still outstanding at the desk: do not take a second payment and do not add the charge by hand.`
          : state === 'unresolved-unknown'
            ? `The connection ended before the charge for booking ${bookingNumber || 'unknown'} could be confirmed. It may have posted. Check Bookings → Charges before collecting anything; keep this entry pending and use the saved operation to retry.`
          : state === 'unresolved-failed'
            ? `The booking charge did not post. Check Bookings → Charges for booking ${bookingNumber || 'unknown'} before retrying; retry uses the same reference and will not post a second charge. Do not add the Day Use charge by hand.`
            : `This entry is waiting for a booking charge. Check Bookings → Charges for booking ${bookingNumber || 'unknown'} before retrying. Retry uses the same reference and will not post a second charge. Do not add the Day Use charge by hand.`
    }
  }

  /** @param {string} id @param {DayUseEntryExpectedView|null} [entry] */
  const handleDelete = (id, entry = null) => {
    const pending = entry ? unresolvedChargeFor(entry) : null
    if (pending) {
      setNotice({
        tone: 'error',
        message: pending.chargePosted === true
          ? 'A booking charge was posted for this entry. Void the charge in Bookings → Charges, then use “Charge voided — clear link” before deleting the entry.'
          : 'This entry still has an unresolved booking charge. Retry it, or clear it after checking Bookings → Charges, before deleting the entry.'
      })
      return
    }
    // A resolved posted entry is a normal completed charge. Deleting the desk
    // entry does not void the money in the booking ledger, so make that
    // deliberate instead of silently orphaning the charge.
    const marker = String(entry?._booking_charge_state || '').trim().toLowerCase()
    const linkedToBooking = marker === 'posted' ||
      String(entry?.payment_method || '').trim().toLowerCase() === CHARGE_TO_BOOKING_PAYMENT.toLowerCase()
    setDeleteRequest({
      id,
      entry,
      warning: linkedToBooking
        ? 'This entry is linked to a posted booking charge. Deleting the entry does not void that charge — it stays in Bookings → Charges.'
        : ''
    })
  }

  const confirmDelete = async () => {
    const request = deleteRequest
    if (!request) return
    const id = request.id
    setDeleteRequest(null)
    setDeleting(id)
    try {
      await window.api.dayuse.delete(id)
      setNotice({ tone: 'success', message: 'The day use entry was removed.' })
    } catch (err) {
      setNotice({ tone: 'error', message: (/** @type {DayUseErrorMessageExpectedView} */ (err))?.message || 'The day use entry could not be removed.' })
    } finally {
      setDeleting(null)
    }
    await refreshUnresolvedCharges()
    load()
    loadInventoryItems()
  }

  /** @param {string} id @param {string} status @param {DayUseEntryExpectedView|null} [entry] */
  const handleStatusUpdate = async (id, status, entry = null) => {
    const pending = entry ? unresolvedChargeFor(entry) : null
    if (pending) {
      setNotice({
        tone: 'error',
        message: pending.chargePosted === true
          ? 'A booking charge was posted for this entry. Fix the entry marker before changing its status.'
          : 'This entry still has an unresolved booking charge. Retry or clear it before changing its status.'
      })
      return
    }
    setStatusUpdating(id)
    try {
      const result = /** @type {DayUseOfflineResultExpectedView} */ (await window.api.dayuse.updateStatus(id, status))
      setEntries((prev) => prev.map((entry) => entry.id === id ? {
        ...entry,
        status,
        ...(result?.offline ? { _pending_sync: true, _sync_state: 'pending', _sync_error: null } : {})
      } : entry))
    } catch (err) {
      setNotice({ tone: 'error', message: (/** @type {DayUseErrorMessageExpectedView} */ (err))?.message || 'Could not update day-use status.' })
    } finally {
      setStatusUpdating(null)
    }
  }

  /** @param {DayUseEntryExpectedView} entry */
  const openSettleModal = (entry) => {
    if (isBookingOwnedTender(entry?.payment_method)) {
      setNotice({ tone: 'error', message: 'This entry is charged to a booking. The booking ledger owns the balance; do not collect it again at the Day Use desk.' })
      return
    }
    const pending = unresolvedChargeFor(entry)
    if (pending) {
      setNotice({
        tone: 'error',
        message: pending.chargePosted === true
          ? 'A booking charge was posted for this entry. Fix the entry marker before settling the balance.'
          : 'This entry still has an unresolved booking charge. Retry or clear it before settling the balance.'
      })
      return
    }
    setSettleModal(entry)
    // The internal pending marker is never a tender option.
    const stored = String(entry?.payment_method || '').trim()
    setSettleMethod(stored && stored.toLowerCase() !== CHARGE_TO_BOOKING_PENDING_PAYMENT.toLowerCase() ? stored : 'Cash')
    setSettleMarkCompleted(true)
  }

  const handleSettleBalance = async () => {
    if (!settleModal?.id) return
    if (isBookingOwnedTender(settleModal.payment_method)) {
      setNotice({ tone: 'error', message: 'This entry is charged to a booking. Settle it in Bookings, not at the Day Use desk.' })
      return
    }
    setSettling(true)
    try {
      const result = /** @type {DayUseOfflineResultExpectedView} */ (await window.api.dayuse.settleBalance(settleModal.id, settleMethod, settleMarkCompleted))
      setEntries((prev) => prev.map((entry) => entry.id === settleModal.id ? {
        ...entry,
        payment_method: settleMethod,
        deposit_amount: Number(entry.total || 0),
        balance_due: 0,
        ...(settleMarkCompleted ? { status: 'completed' } : {}),
        ...(result?.offline ? { _pending_sync: true, _sync_state: 'pending', _sync_error: null } : {})
      } : entry))
      setSettleModal(null)
      setNotice({ tone: 'success', message: 'The balance was settled.' })
    } catch (err) {
      setNotice({ tone: 'error', message: (/** @type {DayUseErrorMessageExpectedView} */ (err))?.message || 'Could not settle the balance.' })
    } finally {
      setSettling(false)
    }
  }

  const handleSaveSlipPDF = async () => {
    if (!slipEntry) return
    setSlipSaving(true)
    try {
      await window.api.receipts.savePDF({
        guestName: slipEntry.guest_name || 'Walk-in',
        bookingId: slipEntry.id,
        invoiceNumber: buildSlipReference(slipEntry)
      })
    } finally {
      setSlipSaving(false)
    }
  }

  const handleSlipWhatsApp = () => {
    if (!slipEntry?.phone) {
      setNotice({ tone: 'error', message: 'This guest does not have a phone number saved.' })
      return
    }
    const row = normalizeDayUseReportRow(slipEntry)
    const message = [
      `${settings?.lodge_name || 'Lodge'} Day Use Slip`,
      '',
      `Guest: ${row.guest}`,
      `Reference: ${buildSlipReference(slipEntry)}`,
      `Date: ${row.date}`,
      `Activity: ${row.templateName || row.activityLabel}`,
      `Access: ${row.accessSummary}`,
      row.resourceName ? `Resource: ${row.resourceName}` : '',
      row.startTime ? `Time: ${row.startTime}${row.endTime ? `-${row.endTime}` : ''}` : '',
      row.extrasSummary ? `Extras: ${row.extrasSummary}` : '',
      `Total: ${currency}${row.total.toFixed(2)}`,
      `Deposit: ${currency}${row.depositAmount.toFixed(2)}`,
      `Balance: ${currency}${row.balanceDue.toFixed(2)}`
    ].filter(Boolean).join('\n')
    const phone = String(slipEntry.phone || '').replace(/\D/g, '')
    const normalizedPhone = !phone.startsWith('267') && phone.length <= 8 ? `267${phone}` : phone
    window.api.shell.openExternal(`https://wa.me/${normalizedPhone}?text=${encodeURIComponent(message)}`)
  }

  const handleSlipEmail = () => {
    if (!slipEntry?.phone && !slipEntry?.guest_name) return
    const row = normalizeDayUseReportRow(slipEntry)
    const subject = `Day Use Slip ${buildSlipReference(slipEntry)}`
    const message = [
      `Guest: ${row.guest}`,
      `Date: ${row.date}`,
      `Activity: ${row.templateName || row.activityLabel}`,
      `Access: ${row.accessSummary}`,
      row.resourceName ? `Resource: ${row.resourceName}` : '',
      row.extrasSummary ? `Extras: ${row.extrasSummary}` : '',
      `Total: ${currency}${row.total.toFixed(2)}`,
      `Deposit: ${currency}${row.depositAmount.toFixed(2)}`,
      `Balance Due: ${currency}${row.balanceDue.toFixed(2)}`
    ].filter(Boolean).join('\n')
    window.api.shell.openExternal(`mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`)
  }

  const selectedOutstandingEntries = filteredEntries.filter((entry) => Number(entry.balance_due || 0) > 0 && normalizeDayUseStatus(entry.status) !== 'cancelled' && !isBookingOwnedTender(entry.payment_method))

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <div className={slipEntry ? 'no-print' : ''}>
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <Briefcase size={26} className="text-cyan-600" />
            <div>
              <h1 className="text-2xl font-bold text-gray-900">Day Use</h1>
              <p className="text-sm text-gray-500">Flexible walk-in entries for business-defined activities and day visits.</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button onClick={() => setShowSetup((prev) => !prev)} className="flex items-center gap-2 border border-gray-300 hover:bg-gray-50 text-gray-700 px-4 py-2.5 rounded-lg font-medium text-sm transition-colors">
              <ClipboardList size={16} /> {showSetup ? 'Hide Setup' : 'Activity Setup'}
            </button>
            <button onClick={openCreate} className="flex items-center gap-2 bg-cyan-600 hover:bg-cyan-700 text-white px-4 py-2.5 rounded-lg font-medium text-sm transition-colors">
              <Plus size={16} /> Add Entry
            </button>
          </div>
        </div>

        <div className="mb-5 flex items-center gap-2">
          {['desk', 'schedule', 'guestlist'].map((v) => (
            <button key={v} onClick={() => setView(v)} aria-pressed={view === v} className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${view === v ? 'bg-cyan-600 text-white' : 'border border-gray-300 text-gray-700 hover:bg-gray-50'}`}>
              {v === 'desk' ? 'Desk' : v === 'schedule' ? 'Daily Schedule' : 'Guest List'}
            </button>
          ))}
        </div>

        {notice && (
          <div
            role={notice.tone === 'error' ? 'alert' : 'status'}
            className={`mb-4 flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm ${
              notice.tone === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-800'
                : notice.tone === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-cyan-200 bg-cyan-50 text-cyan-800'
            }`}
          >
            <span>{notice.message}</span>
            <button
              type="button"
              aria-label="Dismiss message"
              onClick={() => setNotice(null)}
              className="shrink-0 text-current opacity-70 hover:opacity-100"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {unresolvedCharges.length > 0 && (
          <div className="mb-4 space-y-2">
            {unresolvedCharges.map((charge) => (
              <div key={charge.entryId} className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 flex items-start justify-between gap-3">
                <span>
                  {charge.message}
                  <span className="block text-xs text-rose-600 mt-1">
                    {charge.guestName ? `${charge.guestName} · ` : ''}{charge.activityName ? `${charge.activityName} · ` : ''}{charge.date || ''}
                    {charge.bookingNumber ? ` · booking ${charge.bookingNumber}` : ''} · entry {charge.entryId.slice(0, 8)}
                  </span>
                </span>
                <span className="flex shrink-0 flex-wrap gap-2">
                  {charge.chargePosted === true ? (
                    <>
                      <button type="button" onClick={() => fixUnresolvedEntry(charge)} className="text-xs font-medium text-rose-700 underline">Fix entry</button>
                      <button type="button" onClick={() => clearVoidedChargeLink(charge)} className="text-xs font-medium text-rose-700 underline">Charge voided — clear link</button>
                    </>
                  ) : charge.state === 'unresolved-queued' ? (
                    <span className="text-xs font-medium text-rose-700">Queued or uncertain — reconcile in Bookings</span>
                  ) : charge.state === 'unresolved-unknown' ? (
                    <button type="button" onClick={() => checkUnresolvedCharge(charge)} disabled={chargeActionBusy} className="text-xs font-medium text-rose-700 underline">Check charge</button>
                  ) : (
                    <>
                      <button type="button" onClick={() => retryUnresolvedCharge(charge)} className="text-xs font-medium text-rose-700 underline">Retry</button>
                      <button type="button" onClick={() => clearUnresolvedCharge(charge)} className="text-xs font-medium text-rose-700 underline">Clear pending</button>
                    </>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}

        {capacityUnverified && (
          <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            Capacity could not be checked offline. This entry will sync when the connection returns.
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 mb-5 no-print">
          <label htmlFor="dayuse-view-date" className="text-sm font-medium text-gray-600">View date:</label>
          <input
            id="dayuse-view-date"
            type="date"
            aria-label="View date"
            value={selectedDate}
            onChange={(event) => setSelectedDate(event.target.value)}
            className="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
          />
          <button onClick={() => setSelectedDate(today())} className="text-xs text-cyan-600 hover:text-cyan-800 font-medium underline">
            Today
          </button>
          <div className="ml-auto flex items-center gap-3 text-xs text-gray-500">
            {lastLoadedAt && <span>Last loaded {lastLoadedAt}</span>}
            <span>Showing {filteredEntries.length} of {entries.length} entries</span>
          </div>
        </div>

        {loadError && (
          <div role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-semibold">Day Use entries could not be loaded.</p>
                <p className="mt-1">{loadError}</p>
                <p className="mt-1 text-xs text-rose-700">
                  {entries.length > 0
                    ? `The list below is the last successful read${lastLoadedAt ? ` at ${lastLoadedAt}` : ''}. It may be out of date.`
                    : 'The list is unknown, not empty. Do not treat this as a day with no guests.'}
                </p>
              </div>
              <button type="button" onClick={() => load()} className="shrink-0 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100">
                Retry
              </button>
            </div>
          </div>
        )}

        <div className={view === 'desk' ? '' : 'hidden'}>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 mb-6 no-print">
          <div className="bg-white rounded-xl border border-gray-200 p-4 text-center shadow-sm">
            <p className="text-xs text-gray-500 mb-1">Adults</p>
            <p className="text-2xl font-bold text-gray-800">{totalAdults}</p>
          </div>
          <div className="bg-white rounded-xl border border-gray-200 p-4 text-center shadow-sm">
            <p className="text-xs text-gray-500 mb-1">Children</p>
            <p className="text-2xl font-bold text-gray-800">{totalChildren}</p>
          </div>
          <div className="bg-amber-50 rounded-xl border border-amber-200 p-4 text-center shadow-sm">
            <p className="text-xs text-amber-700 mb-1">Extras Sold</p>
            <p className="text-2xl font-bold text-amber-800">{totalExtrasSold}</p>
          </div>
          <div className="bg-cyan-50 rounded-xl border border-cyan-200 p-4 text-center shadow-sm">
            <p className="text-xs text-cyan-600 mb-1">Revenue</p>
            <p className="text-2xl font-bold text-cyan-700">{currency}{totalRevenue.toFixed(2)}</p>
          </div>
          <div className="bg-violet-50 rounded-xl border border-violet-200 p-4 text-center shadow-sm">
            <p className="text-xs text-violet-600 mb-1">Outstanding</p>
            <p className="text-2xl font-bold text-violet-700">{currency}{totalOutstanding.toFixed(2)}</p>
          </div>
        </div>

        {activityStats.length > 0 && (
          <div className="mb-6 flex flex-wrap gap-2 no-print">
            {activityStats.map((stat) => (
              <span key={stat.label} className="inline-flex items-center gap-2 rounded-full bg-cyan-50 px-3 py-1.5 text-xs font-medium text-cyan-700">
                {stat.label} · {stat.count} · {currency}{stat.revenue.toFixed(2)}
              </span>
            ))}
          </div>
        )}

        <div className="mb-6 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm no-print">
          <div className="grid gap-3 lg:grid-cols-[1.4fr_repeat(4,1fr)]">
            <label className="rounded-xl border border-gray-200 px-3 py-2.5 text-sm text-gray-600 flex items-center gap-2">
              <Search size={14} className="text-gray-400" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                aria-label="Search day use entries"
                placeholder="Search guest, template, resource, or extras"
                className="w-full bg-transparent outline-none"
              />
            </label>
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className="rounded-xl border border-gray-200 px-3 py-2.5 text-sm bg-white text-gray-700">
              <option value="all">All statuses</option>
              {DAY_USE_STATUS_OPTIONS.map((status) => <option key={status} value={status}>{STATUS_LABELS[status]}</option>)}
            </select>
            <select value={activityFilter} onChange={(event) => setActivityFilter(event.target.value)} className="rounded-xl border border-gray-200 px-3 py-2.5 text-sm bg-white text-gray-700">
              <option value="all">All activities</option>
              {activityFilterOptions.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            <select value={resourceFilter} onChange={(event) => setResourceFilter(event.target.value)} className="rounded-xl border border-gray-200 px-3 py-2.5 text-sm bg-white text-gray-700">
              <option value="all">All resources</option>
              <option value="none">No resource</option>
              {resources.map((resource) => <option key={resource.key} value={resource.key}>{resource.name}</option>)}
            </select>
            <select value={balanceFilter} onChange={(event) => setBalanceFilter(event.target.value)} className="rounded-xl border border-gray-200 px-3 py-2.5 text-sm bg-white text-gray-700">
              <option value="all">All balances</option>
              <option value="open">Balance due</option>
              <option value="cleared">Fully paid</option>
            </select>
          </div>
          {selectedOutstandingEntries.length > 0 && (
            <div className="mt-4 rounded-xl border border-violet-200 bg-violet-50 px-4 py-3">
              <p className="text-sm font-semibold text-violet-900">Balance follow-up queue</p>
              <p className="mt-1 text-xs text-violet-700">
                {selectedOutstandingEntries.length} day-use entr{selectedOutstandingEntries.length === 1 ? 'y still carries' : 'ies still carry'} a balance on this view.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {selectedOutstandingEntries.slice(0, 4).map((entry) => (
                  <button key={`queue-${entry.id}`} onClick={() => openSettleModal(entry)} className="inline-flex items-center gap-2 rounded-full border border-violet-200 bg-white px-3 py-1.5 text-xs font-medium text-violet-800">
                    <CreditCard size={12} />
                    {entry.guest_name} · {currency}{Number(entry.balance_due || 0).toFixed(2)}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {showSetup && (
          <div className="grid gap-6 mb-8 lg:grid-cols-2">
            {(configError || configSuccess) && (
              <div className={`lg:col-span-2 rounded-lg px-3 py-2 text-sm ${configError ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-emerald-50 text-emerald-700 border border-emerald-200'}`}>
                {configError || configSuccess}
              </div>
            )}
            <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-lg font-bold text-gray-900">Activity Templates</h2>
                  <p className="text-sm text-gray-500">Create lodge-specific walk-in activities, pricing defaults, and bundled extras.</p>
                </div>
              </div>
              <div className="space-y-3 mb-4">
                {configTemplates.map((template) => (
                  <div key={template.key} className={`rounded-xl border p-3 ${template.archived === true ? 'border-gray-200 bg-gray-50' : 'border-gray-200'}`}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold text-gray-900">
                          {template.name}
                          {template.archived === true && <span className="ml-2 rounded-full bg-gray-200 px-2 py-0.5 text-[11px] font-medium text-gray-600">Archived</span>}
                        </p>
                        <p className="text-xs text-gray-500 mt-1">{template.description || getDayUseActivityLabel(template)}</p>
                        <p className="text-xs text-cyan-700 mt-2">
                          {PRICING_MODE_LABELS[template.pricing_mode]} · {template.activity_type && template.activity_type !== 'facility' ? (ACTIVITY_TYPE_LABELS[template.activity_type] || template.activity_type) : ''}
                          {template.pricing_mode === 'per_person' ? ` · ${currency}${Number(template.fee_per_adult || 0).toFixed(2)}/adult` : ''}
                          {template.pricing_mode === 'flat' ? ` · ${currency}${Number(template.flat_fee || 0).toFixed(2)}` : ''}
                          {template.pricing_mode === 'hourly' ? ` · ${currency}${Number(template.hourly_rate || 0).toFixed(2)}/hr` : ''}
                          {template.pricing_mode === 'package' ? ` · ${template.package_name || 'Package'} ${currency}${Number(template.package_fee || 0).toFixed(2)}` : ''}
                        </p>
                        <p className="text-xs text-gray-500 mt-1">
                          Open: {describeDayUseOperatingDays(template.operating_days)}
                          {template.season_start || template.season_end ? ` · Season ${template.season_start || 'any'} to ${template.season_end || 'any'}` : ''}
                          {(template.usual_start_times || []).length > 0 ? ` · Usual times ${(template.usual_start_times || []).join(', ')}` : ''}
                        </p>
                        {(template.bundled_extras || []).length > 0 && (
                          <p className="text-xs text-amber-700 mt-2">
                            Bundle: {(template.bundled_extras || []).map((extra) => `${extra.name} x${extra.quantity}`).join(', ')}
                          </p>
                        )}
                        {(effectiveDayUseSessionLimit(template) > 0 || Number(template.min_participants || 0) > 0 || Number(template.min_age || 0) > 0 || (template.closed_dates || []).length > 0 || (template.resource_needs || []).length > 0) && (
                          <p className="text-xs text-gray-500 mt-2">
                            {effectiveDayUseSessionLimit(template) > 0 ? `Maximum ${effectiveDayUseSessionLimit(template)} people per session` : 'No session limit'}
                            {Number(template.min_participants || 0) > 0 ? ` · min ${template.min_participants}` : ''}
                            {Number(template.min_age || 0) > 0 ? ` · ${template.min_age}+` : ''}
                            {(template.closed_dates || []).length > 0 ? ` · closed ${(template.closed_dates || []).join(', ')}` : ''}
                            {(template.resource_needs || []).length > 0 ? ` · planning requirements: ${(template.resource_needs || []).map((r) => `${r.resource_name} x${r.quantity}`).join(', ')}` : ''}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <button type="button" onClick={() => startEditTemplate(template)} className="rounded-lg border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50">
                          Edit
                        </button>
                        <button type="button" onClick={() => toggleTemplateArchived(template)} className="rounded-lg border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50">
                          {template.archived === true ? 'Restore' : 'Archive'}
                        </button>
                        <button type="button" onClick={() => removeTemplate(template.key)} aria-label={`Delete ${template.name}`} className="text-gray-400 hover:text-red-600">
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                    {templateDeleteKey === template.key && (
                      <div role="alertdialog" aria-label="Confirm delete" className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                        <p>Delete “{template.name}”? Existing entries keep their recorded activity name. Archive the activity instead if you only want to stop new bookings.</p>
                        <div className="mt-2 flex gap-2">
                          <button type="button" onClick={() => confirmRemoveTemplate(template.key)} disabled={configSaving} className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-60">
                            Delete activity
                          </button>
                          <button type="button" onClick={() => setTemplateDeleteKey('')} className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-800 hover:bg-rose-100">
                            Keep activity
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <div className="rounded-xl border border-cyan-200 bg-cyan-50 p-3">
                <p className="text-sm font-semibold text-cyan-900">{editingTemplateKey ? 'Edit activity' : 'Add activity'}</p>
                <p className="text-xs text-cyan-800 mt-1">
                  {editingTemplateKey
                    ? 'Changes apply to new entries. Existing entries keep their recorded name and totals.'
                    : 'Saved here for every terminal on this lodge profile.'}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3 mt-3">
                <div className="col-span-2">
                  <label htmlFor="dayuse-setup-activity-name" className="mb-1 block text-xs font-medium text-gray-700">Activity name</label>
                  <input id="dayuse-setup-activity-name" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" placeholder="Activity name" value={templateDraft.name} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, name: event.target.value }))} />
                </div>
                <div>
                  <label htmlFor="dayuse-setup-pricing-mode" className="mb-1 block text-xs font-medium text-gray-700">Pricing mode</label>
                  <select id="dayuse-setup-pricing-mode" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm bg-white" value={templateDraft.pricing_mode} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, pricing_mode: event.target.value }))}>
                    {DAY_USE_PRICING_MODES.map((mode) => <option key={mode} value={mode}>{PRICING_MODE_LABELS[mode]}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="dayuse-setup-description" className="mb-1 block text-xs font-medium text-gray-700">Description</label>
                  <input id="dayuse-setup-description" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" placeholder="Optional description" value={templateDraft.description} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, description: event.target.value }))} />
                </div>
                {templateDraft.pricing_mode === 'per_person' && (
                  <>
                    <div>
                      <label htmlFor="dayuse-setup-adult-price" className="mb-1 block text-xs font-medium text-gray-700">Adult price ({currency})</label>
                      <input id="dayuse-setup-adult-price" type="number" min="0" step="0.01" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={templateDraft.fee_per_adult} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, fee_per_adult: event.target.value }))} />
                    </div>
                    <div>
                      <label htmlFor="dayuse-setup-child-price" className="mb-1 block text-xs font-medium text-gray-700">Child price ({currency})</label>
                      <input id="dayuse-setup-child-price" type="number" min="0" step="0.01" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={templateDraft.fee_per_child} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, fee_per_child: event.target.value }))} />
                    </div>
                  </>
                )}
                {templateDraft.pricing_mode === 'flat' && (
                  <div className="col-span-2">
                    <label htmlFor="dayuse-setup-flat-price" className="mb-1 block text-xs font-medium text-gray-700">Flat price ({currency})</label>
                    <input id="dayuse-setup-flat-price" type="number" min="0" step="0.01" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={templateDraft.flat_fee} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, flat_fee: event.target.value }))} />
                  </div>
                )}
                {templateDraft.pricing_mode === 'hourly' && (
                  <>
                    <div>
                      <label htmlFor="dayuse-setup-hourly-price" className="mb-1 block text-xs font-medium text-gray-700">Hourly price ({currency} per hour)</label>
                      <input id="dayuse-setup-hourly-price" type="number" min="0" step="0.01" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={templateDraft.hourly_rate} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, hourly_rate: event.target.value }))} />
                    </div>
                    <div>
                      <label htmlFor="dayuse-setup-default-hours" className="mb-1 block text-xs font-medium text-gray-700">Default duration (hours)</label>
                      <input id="dayuse-setup-default-hours" type="number" min="0" step="0.5" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={templateDraft.default_duration_hours} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, default_duration_hours: event.target.value }))} />
                    </div>
                  </>
                )}
                {templateDraft.pricing_mode === 'package' && (
                  <>
                    <div>
                      <label htmlFor="dayuse-setup-package-name" className="mb-1 block text-xs font-medium text-gray-700">Package name</label>
                      <input id="dayuse-setup-package-name" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={templateDraft.package_name} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, package_name: event.target.value }))} />
                    </div>
                    <div>
                      <label htmlFor="dayuse-setup-package-price" className="mb-1 block text-xs font-medium text-gray-700">Package price ({currency})</label>
                      <input id="dayuse-setup-package-price" type="number" min="0" step="0.01" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={templateDraft.package_fee} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, package_fee: event.target.value }))} />
                    </div>
                  </>
                )}
              </div>

              <div className="mt-3">
                <p className="text-xs font-semibold text-gray-700 mb-2">What the price includes</p>
                <div className="flex flex-wrap items-center gap-4">
                  <label className="inline-flex items-center gap-2 text-xs text-gray-600">
                    <input type="checkbox" checked={templateDraft.includes_pool} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, includes_pool: event.target.checked }))} />
                    Swimming pool access
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-gray-600">
                    <input type="checkbox" checked={templateDraft.includes_facility_access} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, includes_facility_access: event.target.checked }))} />
                    General facility access (lounges, bar, kitchen)
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-gray-600">
                    <input type="checkbox" checked={templateDraft.includes_braai} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, includes_braai: event.target.checked }))} />
                    Braai area
                  </label>
                </div>
                <p className="mt-1 text-xs text-gray-400">Leave all unticked for activities that are only an entry fee, e.g. a guided tour.</p>
              </div>

              <div className="mt-4 rounded-xl border border-gray-200 bg-gray-50 p-4">
                <p className="text-sm font-semibold text-gray-700 mb-3">Booking rules (optional)</p>
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-xs text-gray-600">
                    Maximum people per session
                    <input type="number" min="0" className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" value={templateDraft.capacity_per_slot} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, capacity_per_slot: event.target.value, max_participants: event.target.value }))} />
                    <span className="mt-1 block text-xs text-gray-500">Total adults and children across all bookings for this activity at the same date and start time. Enter 0 for no limit.</span>
                  </label>
                  <label className="text-xs text-gray-600">
                    Minimum people for this activity to run
                    <input type="number" min="0" className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" value={templateDraft.min_participants} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, min_participants: event.target.value }))} />
                  </label>
                  <label className="text-xs text-gray-600">
                    Minimum age (advisory only)
                    <input type="number" min="0" className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" value={templateDraft.min_age} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, min_age: event.target.value }))} />
                  </label>
                </div>

                <div className="mt-4">
                  <p className="text-xs font-semibold text-gray-700 mb-1">Open days</p>
                  <div className="flex flex-wrap gap-2">
                    {DAY_USE_DAY_LABELS.map((label, day) => {
                      const checked = (templateDraft.operating_days || []).includes(day)
                      return (
                        <label key={label} className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${checked ? 'border-cyan-300 bg-cyan-50 text-cyan-800' : 'border-gray-300 text-gray-600'}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(event) => setTemplateDraft((prev) => ({
                              ...prev,
                              operating_days: event.target.checked
                                ? Array.from(new Set([...(prev.operating_days || []), day])).sort((a, b) => a - b)
                                : (prev.operating_days || []).filter((value) => value !== day)
                            }))}
                          />
                          {label}
                        </label>
                      )
                    })}
                  </div>
                  <p className="mt-1 text-xs text-gray-400">An activity with no open days cannot be booked.</p>
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <label className="text-xs text-gray-600">
                      Season start (optional)
                      <input type="date" className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" value={templateDraft.season_start} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, season_start: event.target.value }))} />
                    </label>
                    <label className="text-xs text-gray-600">
                      Season end (optional)
                      <input type="date" className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" value={templateDraft.season_end} onChange={(event) => setTemplateDraft((prev) => ({ ...prev, season_end: event.target.value }))} />
                    </label>
                  </div>
                </div>

                <div className="mt-4">
                  <p className="text-xs font-semibold text-gray-700 mb-1">Usual start times</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <input type="time" aria-label="Usual start time" className="border border-gray-300 rounded-lg px-3 py-2 text-sm" value={usualTimeDraft} onChange={(event) => setUsualTimeDraft(event.target.value)} />
                    <button type="button" onClick={() => {
                      const time = normalizeDayUseStartTime(usualTimeDraft)
                      if (!time) { setConfigError('Enter a valid start time in HH:MM format.'); return }
                      setTemplateDraft((prev) => ({ ...prev, usual_start_times: normalizeUsualStartTimes([...(prev.usual_start_times || []), time]) }))
                      setUsualTimeDraft('')
                    }} className="px-3 py-2 text-xs font-medium border border-gray-300 rounded-lg text-gray-700 hover:bg-white">Add time</button>
                    {(templateDraft.usual_start_times || []).map((time) => (
                      <span key={time} className="inline-flex items-center gap-1 rounded-full bg-cyan-50 border border-cyan-200 px-2.5 py-1 text-xs text-cyan-800">
                        {time}
                        <button type="button" aria-label={`Remove ${time}`} onClick={() => setTemplateDraft((prev) => ({ ...prev, usual_start_times: (prev.usual_start_times || []).filter((value) => value !== time) }))} className="text-cyan-600 hover:text-cyan-900">×</button>
                      </span>
                    ))}
                  </div>
                  <p className="mt-1 text-xs text-gray-400">These configured activity times are schedule groupings. They do not create a separate session or reserve resources.</p>
                </div>

                <div className="mt-4">
                  <p className="text-xs font-semibold text-gray-700 mb-1">Closed dates</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <input type="date" aria-label="Closed date" className="border border-gray-300 rounded-lg px-3 py-2 text-sm" value={closedDateDraft} onChange={(event) => setClosedDateDraft(event.target.value)} />
                    <button type="button" onClick={() => {
                      const value = String(closedDateDraft || '').trim()
                      if (!value) return
                      if ((templateDraft.closed_dates || []).includes(value)) return
                      setTemplateDraft((prev) => ({ ...prev, closed_dates: [...(prev.closed_dates || []), value].sort() }))
                      setClosedDateDraft('')
                    }} className="px-3 py-2 text-xs font-medium border border-gray-300 rounded-lg text-gray-700 hover:bg-white">Add</button>
                    {(templateDraft.closed_dates || []).map((date) => (
                      <span key={date} className="inline-flex items-center gap-1 rounded-full bg-rose-50 border border-rose-200 px-2.5 py-1 text-xs text-rose-700">
                        {date}
                        <button type="button" onClick={() => setTemplateDraft((prev) => ({ ...prev, closed_dates: (prev.closed_dates || []).filter((d) => d !== date) }))} className="text-rose-500 hover:text-rose-800">×</button>
                      </span>
                    ))}
                    {(templateDraft.closed_dates || []).length === 0 && <span className="text-xs text-gray-400">No closed dates.</span>}
                  </div>
                </div>

                <div className="mt-4">
                  <p className="text-xs font-semibold text-gray-700 mb-1">Resource requirements</p>
                  <p className="mb-2 text-xs text-gray-500">These quantities are planning information. They do not reserve a resource or confirm availability.</p>
                  <div className="space-y-2">
                    {(templateDraft.resource_needs || []).map((need, index) => (
                      <div key={`${need.resource_key}-${index}`} className="grid grid-cols-[1.4fr_0.6fr_auto] gap-2 items-center">
                        <label className="sr-only" htmlFor={`dayuse-resource-need-${index}`}>Required resource {index + 1}</label><select id={`dayuse-resource-need-${index}`} className="border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white" value={need.resource_key} onChange={(event) => {
                          const key = event.target.value
                          const resource = resources.find((r) => r.key === key)
                          setTemplateDraft((prev) => ({
                            ...prev,
                            resource_needs: (prev.resource_needs || []).map((n, i) => (i === index ? { ...n, resource_key: key, resource_name: resource?.name || n.resource_name } : n))
                          }))
                        }}>
                          <option value="">Select a resource</option>
                          {resources.map((resource) => <option key={resource.key} value={resource.key}>{resource.name}</option>)}
                        </select>
                        <label className="sr-only" htmlFor={`dayuse-resource-quantity-${index}`}>Required quantity for resource {index + 1}</label><input id={`dayuse-resource-quantity-${index}`} type="number" min="1" className="border border-gray-300 rounded-lg px-3 py-2 text-sm" value={need.quantity} onChange={(event) => {
                          const quantity = Number(event.target.value || 1)
                          setTemplateDraft((prev) => ({
                            ...prev,
                            resource_needs: (prev.resource_needs || []).map((n, i) => (i === index ? { ...n, quantity } : n))
                          }))
                        }} />
                        <button type="button" onClick={() => setTemplateDraft((prev) => ({ ...prev, resource_needs: (prev.resource_needs || []).filter((_, i) => i !== index) }))} className="h-9 w-9 rounded-lg border border-gray-300 text-gray-400 hover:text-red-600">×</button>
                      </div>
                    ))}
                    <button type="button" onClick={() => setTemplateDraft((prev) => ({ ...prev, resource_needs: [...(prev.resource_needs || []), { resource_key: '', resource_name: '', quantity: 1 }] }))} className="px-3 py-2 text-xs font-medium border border-gray-300 rounded-lg text-gray-700 hover:bg-white">+ Add resource</button>
                    {(templateDraft.resource_needs || []).length === 0 && <span className="text-xs text-gray-400">No resource requirements.</span>}
                  </div>
                </div>
              </div>

              <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4">
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-amber-900">Bundled extras</h3>
                    <p className="text-xs text-amber-800">Save optional add-ons for reuse when a business chooses to bundle them.</p>
                  </div>
                  <button type="button" onClick={() => setTemplateDraft((prev) => ({ ...prev, bundled_extras: [...(prev.bundled_extras || []), createExtraDraft()] }))} className="text-xs font-medium text-amber-900 hover:underline">
                    + Add bundle item
                  </button>
                </div>
                <div className="space-y-3">
                  {(templateDraft.bundled_extras || []).map((extra) => (
                    <div key={extra.id} className="grid grid-cols-[1.1fr_1.1fr_0.6fr_0.8fr_auto] gap-3 items-end">
                      <select className="border border-gray-300 rounded-lg px-3 py-2.5 text-sm bg-white" value={extra.inventory_item_id} onChange={(event) => updateTemplateBundleExtra(extra.id, { inventory_item_id: event.target.value })}>
                        <option value="">Custom / not stock-linked</option>
                        {inventoryItems.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                      </select>
                      <input className="border border-gray-300 rounded-lg px-3 py-2.5 text-sm" placeholder="Bundle item name" value={extra.name} onChange={(event) => updateTemplateBundleExtra(extra.id, { name: event.target.value })} />
                      <input type="number" min="0" step="0.1" className="border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={extra.quantity} onChange={(event) => updateTemplateBundleExtra(extra.id, { quantity: event.target.value })} />
                      <input type="number" min="0" step="0.01" className="border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={extra.unit_price} onChange={(event) => updateTemplateBundleExtra(extra.id, { unit_price: event.target.value })} />
                      <button type="button" onClick={() => setTemplateDraft((prev) => ({ ...prev, bundled_extras: (prev.bundled_extras || []).filter((entry) => entry.id !== extra.id) }))} className="h-10 w-10 rounded-lg border border-amber-200 text-amber-700 hover:bg-amber-100">
                        <Trash2 size={14} className="mx-auto" />
                      </button>
                    </div>
                  ))}
                  {(templateDraft.bundled_extras || []).length === 0 && (
                    <div className="text-sm text-amber-800 flex items-center gap-2">
                      <Flame size={14} />
                      No bundled extras yet.
                    </div>
                  )}
                </div>
              </div>

              <div className="mt-4 flex items-center gap-3">
                <button type="button" onClick={addTemplate} disabled={configSaving} className="inline-flex items-center gap-2 bg-cyan-600 hover:bg-cyan-700 text-white px-4 py-2 rounded-lg text-sm font-medium disabled:opacity-60">
                  <Save size={14} /> {editingTemplateKey ? 'Save activity changes' : 'Add template'}
                </button>
                {editingTemplateKey && (
                  <button type="button" onClick={cancelEditTemplate} disabled={configSaving} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-60">
                    Cancel edit
                  </button>
                )}
                {!editingTemplateKey && (
                  <button type="button" onClick={cancelEditTemplate} className="text-xs text-gray-500 hover:text-gray-700 underline">
                    Clear draft
                  </button>
                )}
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-sm">
              <h2 className="text-lg font-bold text-gray-900">Resources</h2>
              <p className="text-sm text-gray-500 mb-4">Use business-named spaces, vehicles, equipment and other shared assets. These are shared with Lodge Events; setup names alone do not confirm availability.</p>
              <div className="space-y-3 mb-4">
                {configResources.map((resource) => {
                  const bookingsUsingResource = entries.filter((entry) => {
                    const identities = [entry.resource_key, entry.resource_name].map((value) => String(value || '').trim())
                    return identities.includes(String(resource.key || '').trim()) || identities.includes(String(resource.name || '').trim())
                  })
                  return (
                    <div key={resource.key} className="rounded-xl border border-gray-200 p-3 flex items-start justify-between gap-3">
                      <div>
                        <p className="font-semibold text-gray-900">{resource.name}</p>
                        <p className="text-xs text-gray-500 mt-1">{resource.type}{resource.notes ? ` · ${resource.notes}` : ''}</p>
                        {bookingsUsingResource.length > 0 && (
                          <p className="text-xs text-cyan-700 mt-2">{bookingsUsingResource.length} booking(s) on {selectedDate}</p>
                        )}
                      </div>
                      <button type="button" onClick={() => removeResource(resource.key)} className="text-gray-400 hover:text-red-600">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  )
                })}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="text-xs text-gray-600">Resource name<input className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={resourceDraft.name} onChange={(event) => setResourceDraft((prev) => ({ ...prev, name: event.target.value }))} /></label>
                <label className="text-xs text-gray-600">Type<input className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={resourceDraft.type} onChange={(event) => setResourceDraft((prev) => ({ ...prev, type: event.target.value }))} /></label>
                <label className="text-xs text-gray-600">Notes<input className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={resourceDraft.notes} onChange={(event) => setResourceDraft((prev) => ({ ...prev, notes: event.target.value }))} /></label>
              </div>
              <button type="button" onClick={addResource} disabled={configSaving} className="mt-4 inline-flex items-center gap-2 bg-violet-600 hover:bg-violet-700 text-white px-4 py-2 rounded-lg text-sm font-medium disabled:opacity-60">
                <Save size={14} /> Add resource
              </button>
            </div>
          </div>
        )}

        {loading ? (
          <div className="text-center py-16 text-gray-400">Loading...</div>
        ) : filteredEntries.length === 0 ? (
          <div className="bg-white rounded-xl border border-gray-200 text-center py-16">
            <Briefcase size={40} className="text-gray-300 mx-auto mb-3" />
            <p className="text-gray-500 text-sm">No day use entries match this view</p>
            <button onClick={openCreate} className="mt-3 text-cyan-600 text-sm font-medium hover:underline">
              Add the first entry
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredEntries.map((entry) => {
              const syncBadge = getSyncBadge(entry)
              const row = normalizeDayUseReportRow(entry)
              return (
                <div key={entry.id} className={`rounded-xl border p-4 shadow-sm ${entry?._sync_state === 'failed' ? 'bg-rose-50 border-rose-200' : 'bg-white border-gray-200'}`}>
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      {syncBadge && (
                        <div className="mb-2">
                          <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold ${syncBadge.tone}`}>
                            {syncBadge.label}
                          </span>
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold text-gray-900">{entry.guest_name}</p>
                        <span className="text-xs px-2 py-1 rounded-full bg-cyan-50 text-cyan-700">{entry.template_name || getDayUseActivityLabel(entry)}</span>
                        <span className={`text-xs px-2 py-1 rounded-full ${getStatusClasses(entry.status)}`}>{formatDayUseStatus(entry.status)}</span>
                        {entry.includes_braai && <span className="text-xs px-2 py-1 rounded-full bg-amber-50 text-amber-700">Braai</span>}
                        {(() => {
                          const charge = unresolvedChargeFor(entry)
                          if (!charge) return null
                          return (
                            <span className="inline-flex items-center gap-2 rounded-full bg-rose-50 text-rose-700 px-2 py-1 text-xs">
                              {charge.state === 'unresolved-queued'
                                ? 'Charge to booking — queued, not posted'
                                : charge.chargePosted === true
                                  ? 'Charge to booking — entry update pending'
                                  : 'Charge to booking — pending'}
                              {charge.chargePosted === true ? (
                                <>
                                  <button type="button" onClick={() => fixUnresolvedEntry(charge)} className="font-medium underline">Fix entry</button>
                                  <button type="button" onClick={() => clearVoidedChargeLink(charge)} className="font-medium underline">Charge voided — clear link</button>
                                </>
                              ) : charge.state === 'unresolved-queued' ? (
                                <span className="font-medium">Do not take a second payment</span>
                              ) : charge.state === 'unresolved-unknown' ? (
                                <button type="button" onClick={() => checkUnresolvedCharge(charge)} disabled={chargeActionBusy} className="font-medium underline">Check charge</button>
                              ) : (
                                <>
                                  <button type="button" onClick={() => retryUnresolvedCharge(charge)} className="font-medium underline">Retry</button>
                                  <button type="button" onClick={() => clearUnresolvedCharge(charge)} className="font-medium underline">Clear pending</button>
                                </>
                              )}
                            </span>
                          )
                        })()}
                        {Number(entry.balance_due || 0) > 0 && <span className="text-xs px-2 py-1 rounded-full bg-violet-50 text-violet-700">Balance {currency}{Number(entry.balance_due || 0).toFixed(2)}</span>}
                      </div>
                      <p className="text-sm text-gray-500 mt-1">
                        {entry.adults} adult{entry.adults === 1 ? '' : 's'}{Number(entry.children || 0) > 0 ? ` • ${entry.children} children` : ''}{entry.phone ? ` • ${entry.phone}` : ''}
                      </p>
                      <p className="text-sm text-gray-500 mt-1">
                        {row.accessSummary}
                        {entry.start_time ? ` • ${entry.start_time}${entry.end_time ? `-${entry.end_time}` : ''}` : ''}
                        {Number(entry.duration_hours || 0) > 0 ? ` • ${Number(entry.duration_hours || 0)}h` : ''}
                        {entry.resource_name ? ` • ${entry.resource_name}` : ''}
                      </p>
                      {entry.resource_key && <p className="mt-1 text-xs text-amber-700">{entry._pending_sync ? 'Provisional resource request; it is not reserved yet.' : 'Resource is recorded; availability across Events has not been verified.'}</p>}
                      <p className="text-sm text-gray-500 mt-1">
                        {describeDayUseChargeMarker(entry.payment_method) || 'Tender unavailable'}
                        {Number(entry.deposit_amount || 0) > 0 ? ` • Deposit ${currency}${Number(entry.deposit_amount || 0).toFixed(2)}` : ''}
                      </p>
                      {entry.service_notes && <p className="text-sm text-gray-600 mt-2">{entry.service_notes}</p>}
                      {entry.notes && <p className="text-sm text-gray-600 mt-2">{entry.notes}</p>}
                      {entry._sync_state === 'failed' && entry._sync_error && (
                        <p className="mt-2 text-xs text-rose-700">{entry._sync_error}</p>
                      )}
                      {Array.isArray(entry.extras) && entry.extras.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {entry.extras.map((extra, index) => (
                            <span key={`${entry.id}-extra-${index}`} className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full bg-amber-50 text-amber-800">
                              <Package size={12} />
                              {extra.name} x{Number(extra.quantity || 0)}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-xl font-bold text-gray-900">{currency}{Number(entry.total || 0).toFixed(2)}</p>
                      <select
                        value={normalizeDayUseStatus(entry.status)}
                        onChange={(event) => handleStatusUpdate(entry.id, event.target.value, entry)}
                        disabled={statusUpdating === entry.id}
                        className="mt-2 border border-gray-300 rounded-lg px-2.5 py-1.5 text-xs bg-white"
                      >
                        {DAY_USE_STATUS_OPTIONS.map((status) => <option key={status} value={status}>{STATUS_LABELS[status]}</option>)}
                      </select>
                      <div className="mt-3 flex flex-col items-end gap-2">
                        {Number(entry.balance_due || 0) > 0 && (
                          <button onClick={() => openSettleModal(entry)} disabled={!!unresolvedChargeFor(entry) || isBookingOwnedTender(entry.payment_method)} className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-3 py-2 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-60">
                            <CreditCard size={12} /> Settle balance
                          </button>
                        )}
                        <button onClick={() => setSlipEntry(entry)} className="inline-flex items-center gap-2 rounded-lg border border-cyan-200 bg-cyan-50 px-3 py-2 text-xs font-semibold text-cyan-700 hover:bg-cyan-100">
                          <Printer size={12} /> Slip
                        </button>
                        <button
                          onClick={() => handleDelete(entry.id, entry)}
                          disabled={deleting === entry.id}
                          aria-label={`Remove the entry for ${entry.guest_name}`}
                          className="text-gray-400 hover:text-red-600 p-1 rounded transition-colors"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                    {deleteRequest && deleteRequest.id === entry.id && (
                      <div role="alertdialog" aria-label="Confirm removal" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
                        <p>{deleteRequest.warning || 'Remove this day use entry?'}</p>
                        <div className="mt-2 flex gap-2">
                          <button type="button" onClick={confirmDelete} disabled={deleting === entry.id} className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-60">
                            Remove entry
                          </button>
                          <button type="button" onClick={() => setDeleteRequest(null)} className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-800 hover:bg-rose-100">
                            Keep entry
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
        </div>

        {view === 'schedule' && (
        <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm no-print">
          <h2 className="text-lg font-bold text-gray-900">Daily Schedule</h2>
          <p className="text-sm text-gray-500 mb-4">Grouped by activity and time slot for {selectedDate}.</p>
          {scheduleActivities.length === 0 && (
            <p className="text-sm text-gray-500">No activities yet. Open Activity Setup to create your first activity.</p>
          )}
          {scheduleActivities.length > 0 && dayEntries.length === 0 && (
            <p className="text-sm text-gray-500 mb-4">No bookings for this date.</p>
          )}
          {scheduleActivities.map((activity) => (
            <div key={activity.name} className="mb-6">
              <h3 className="text-base font-semibold text-gray-900 mb-2">{activity.name}</h3>
              {activity.closedReason && (
                <div className="rounded-xl border border-gray-200 p-3 text-sm text-gray-500">Closed — {activity.closedReason}</div>
              )}
              {activity.slots.map((slot) => (
                      <div key={slot.label} className="mb-3 rounded-xl border border-gray-200 p-3">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-sm font-medium text-gray-700">{slot.label || 'Any time'}</span>
                    <span className="text-xs text-gray-500">
                      {slot.booked}{slot.capacity > 0 ? `/${slot.capacity}` : ''} booked{slot.capacity > 0 ? ` · ${slot.remaining} remaining` : ''}
                    </span>
                  </div>
                  {slot.belowMinimum && <p className="text-xs text-amber-700 mb-2">Below the minimum of {slot.minimum} guests.</p>}
                  {slot.needs.length > 0 && <p className="text-xs text-gray-500 mb-2">Planning requirements only (not reserved): {slot.needs.map((n) => `${n.resource_name} x${n.quantity}`).join(', ')}</p>}
                  <div className="space-y-1">
                    {slot.entries.map((entry) => (
                      <div key={entry.id} className="text-sm text-gray-700 flex items-center justify-between gap-2">
                        <span>
                          {entry.guest_name}
                          {groupNameFromNotes(entry.notes) ? ` · ${groupNameFromNotes(entry.notes)}` : ''}
                          <span className="ml-2 text-xs text-gray-500">{formatDayUseStatus(entry.status)}</span>
                        </span>
                        <span className="text-xs text-gray-500">{Number(entry.adults || 0)}a {Number(entry.children || 0)}c</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
        )}

        {view === 'guestlist' && (
        <div id="printable-report" className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center gap-3 mb-4 no-print">
            <h2 className="text-lg font-bold text-gray-900">Guest List</h2>
            <select className="border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white" value={guestListActivity} onChange={(event) => setGuestListActivity(event.target.value)}>
              <option value="">All activities</option>
              {guestListActivityOptions.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            <select aria-label="Filter guest list by status" className="border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white" value={guestListStatus} onChange={(event) => setGuestListStatus(event.target.value)}>
              <option value="active">Active parties ({guestListActiveCount})</option>
              <option value="cancelled">Cancelled parties ({guestListCancelledCount})</option>
              <option value="all">All parties ({guestListActiveCount + guestListCancelledCount})</option>
            </select>
            <select aria-label="Filter guest list by time slot" className="border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white" value={guestListSlot} onChange={(event) => setGuestListSlot(event.target.value)}>
              <option value="">All time slots</option>
              {guestListSlotOptions.map((slot) => <option key={slot} value={slot}>{slot === '__any__' ? 'Any time (no time set)' : slot}</option>)}
            </select>
            <div className="ml-auto flex gap-2">
              <button onClick={() => window.api.receipts.printCurrent?.({ silent: false })} className="px-4 py-2 text-sm font-medium bg-cyan-600 text-white rounded-lg">Print</button>
            </div>
          </div>
          <div className="mb-4">
            <p className="text-sm font-semibold text-gray-900">Guest List — {settings?.lodge_name || 'Property'}</p>
            <p className="text-xs text-gray-500">{selectedDate}{guestListActivity ? ` · ${guestListActivity}` : ''}{guestListSlot ? ` · ${guestListSlot === '__any__' ? 'Any time (no time set)' : guestListSlot}` : ''} · {guestListStatus === 'all' ? 'active and cancelled' : guestListStatus}</p>
            {guestListCancelledCount > 0 && guestListStatus === 'active' && (
              <p className="mt-1 text-xs text-gray-500">{guestListCancelledCount} cancelled {guestListCancelledCount === 1 ? 'party is' : 'parties are'} excluded from this headcount. Select “Cancelled parties” to include them deliberately.</p>
            )}
          </div>
          {guestListEntries.length === 0 && (
            <p className="text-sm text-gray-500">No guests booked for this date.</p>
          )}
          {guestListEntries.length > 0 && (
          <table className="w-full text-sm">
            <thead className="text-xs uppercase text-gray-500">
              <tr>
                <th className="text-left py-2">Guest</th>
                <th className="text-left py-2">Activity</th>
                <th className="text-left py-2">Time slot</th>
                <th className="text-left py-2">Adults</th>
                <th className="text-left py-2">Children</th>
                <th className="text-left py-2">Guests</th>
                <th className="text-left py-2">Phone</th>
                <th className="text-left py-2">Status</th>
                <th className="text-left py-2">Notes</th>
                <th className="text-left py-2">Resources needed</th>
              </tr>
            </thead>
            <tbody>
              {guestListEntries.map((entry) => {
                const template = templates.find((t) => t.name === (entry.template_name || getDayUseActivityLabel(entry)))
                const needs = template?.resource_needs || []
                const groupName = groupNameFromNotes(entry.notes)
                return (
                  <tr key={entry.id} className="border-t border-gray-100">
                    <td className="py-2">{entry.guest_name}{groupName ? ` (${groupName})` : ''}</td>
                    <td className="py-2">{entry.template_name || getDayUseActivityLabel(entry)}</td>
                    <td className="py-2">{entry.start_time || 'Any time'}</td>
                    <td className="py-2">{Number(entry.adults || 0)}</td>
                    <td className="py-2">{Number(entry.children || 0)}</td>
                    <td className="py-2">{Number(entry.adults || 0) + Number(entry.children || 0)}</td>
                    <td className="py-2">{entry.phone || ''}</td>
                    <td className="py-2">{formatDayUseStatus(entry.status)}</td>
                    <td className="py-2">{[
                      groupName ? `Group: ${groupName}` : '',
                      notesWithoutGroup(entry.notes)
                    ].filter(Boolean).join(' · ')}</td>
                    <td className="py-2">{needs.map((n) => `${n.resource_name} x${n.quantity}`).join(', ')}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          )}
          {guestListEntries.length > 0 && (
          <div className="mt-4 text-sm font-medium text-gray-700">
            Totals: {guestListEntries.length} bookings, {guestListEntries.reduce((s, e) => s + Number(e.adults || 0), 0)} adults, {guestListEntries.reduce((s, e) => s + Number(e.children || 0), 0)} children, {guestListEntries.reduce((s, e) => s + Number(e.adults || 0) + Number(e.children || 0), 0)} total guests
          </div>
          )}
        </div>
        )}

      {showForm && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="dayuse-entry-title"
            onKeyDown={(event) => {
              if (event.key === 'Escape') { setShowForm(false); return }
              if (event.key !== 'Tab') return
              // The selector only matches focusable HTML controls; this expected DOM view is erased and performs no runtime validation.
              const items = /** @type {HTMLElement[]} */ (Array.from(event.currentTarget.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))).filter((item) => item.offsetParent !== null)
              if (!items.length) return
              const first = items[0], last = items[items.length - 1]
              if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
              else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
            }}
            className="bg-white rounded-2xl w-full max-w-5xl max-h-[92vh] overflow-y-auto shadow-2xl"
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
              <h2 id="dayuse-entry-title" className="text-lg font-bold text-gray-900">Day Use Entry</h2>
              <button type="button" onClick={() => setShowForm(false)} aria-label="Close the entry form" className="text-gray-400 hover:text-gray-600">
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSave} className="px-6 py-5 space-y-5">
              {error && <ErrorNotice className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-4 py-3 text-sm">{error}</ErrorNotice>}
              {resourceConflict && form.date === selectedDate && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 flex items-start gap-2">
                  <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                  <div>
                    <p className="font-semibold">Resource clash detected</p>
                    <p className="mt-1">{resourceConflict.resource_name || form.resource_name} is already assigned for {resourceConflict.start_time || 'an overlapping slot'}.</p>
                  </div>
                </div>
              )}

              {formRuleCheck.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                  <p className="font-semibold">Activity warning</p>
                  <ul className="mt-1 list-disc pl-5 space-y-1">
                    {formRuleCheck.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                  </ul>
                  <label className="mt-3 inline-flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      aria-label="Accept the activity rule exception and save it as a private booking"
                      checked={ruleWarningsAccepted}
                      onChange={(event) => setAcceptedRuleSignature(event.target.checked ? ruleSignature : '')}
                    />
                    <span>
                      I have agreed this exception with the guest and want to save it as a private booking.
                      The activity, date or party size changing requires a new confirmation.
                    </span>
                  </label>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Date *</label>
                  <input type="date" aria-label="Entry date" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500" value={form.date} onChange={(event) => set('date', event.target.value)} required />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Single or Group</label>
                  <div className="flex gap-2">
                    <button type="button" aria-pressed={!groupMode} onClick={() => { setGroupMode(false); setGroupName('') }} className={`px-3 py-2 text-sm rounded-lg border ${!groupMode ? 'bg-cyan-600 text-white border-cyan-600' : 'border-gray-300 text-gray-700'}`}>Single</button>
                    <button type="button" aria-pressed={groupMode} onClick={() => setGroupMode(true)} className={`px-3 py-2 text-sm rounded-lg border ${groupMode ? 'bg-cyan-600 text-white border-cyan-600' : 'border-gray-300 text-gray-700'}`}>Group</button>
                  </div>
                </div>
                {groupMode && (
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Group name (optional)</label>
                    <input className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={groupName} onChange={(event) => setGroupName(event.target.value)} placeholder="e.g. Smith family" />
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Guest Name *</label>
                  <input aria-label="Guest name" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500" placeholder="e.g. John Doe" value={form.guest_name} onChange={(event) => set('guest_name', event.target.value)} required autoFocus />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Phone</label>
                  <input aria-label="Phone number" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500" placeholder="Optional" value={form.phone} onChange={(event) => set('phone', event.target.value)} />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Status</label>
                  <select aria-label="Entry status" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm bg-white" value={form.status} onChange={(event) => set('status', event.target.value)}>
                    {DAY_USE_STATUS_OPTIONS.map((status) => <option key={status} value={status}>{STATUS_LABELS[status]}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Saved activity</label>
                  <select aria-label="Saved activity" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500 bg-white" value={form.template_key} onChange={(event) => handleTemplateChange(event.target.value)}>
                    <option value="">Custom activity (type a name)</option>
                    {activeTemplates.map((template) => <option key={template.key} value={template.key}>{template.name}</option>)}
                  </select>
                  <p className="mt-1 text-xs text-gray-400">Pick a saved activity or type a one-off name.</p>
                  {slotRemaining && (
                    <p className="mt-1 text-xs text-cyan-700">{slotRemaining.remaining} of {slotRemaining.capacity} places remain for this time slot.</p>
                  )}
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Activity name</label>
                  <input list="dayuse-activity-suggestions" aria-label="Activity name" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500" value={form.template_name || ''} onChange={(event) => handleActivityNameChange(event.target.value)} placeholder="Type your own (e.g. Kayaking)" />
                  <datalist id="dayuse-activity-suggestions">{activeTemplates.map((template) => <option key={template.key} value={template.name} />)}</datalist>
                  {matchedActivity && (
                    <p className="mt-1 text-xs text-cyan-700">Using saved activity "{String(matchedActivity.name).trim()}".</p>
                  )}
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Start Time</label>
                  <input type="time" aria-label="Start time" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={form.start_time} onChange={(event) => set('start_time', event.target.value)} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Duration (hours)</label>
                  <input type="number" min="0" step="0.5" aria-label="Duration in hours" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={form.duration_hours} onChange={(event) => set('duration_hours', event.target.value)} />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Adults *</label>
                  <input type="number" min="0" aria-label="Adults" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={form.adults} onChange={(event) => set('adults', event.target.value)} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Children</label>
                  <input type="number" min="0" aria-label="Children" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={form.children} onChange={(event) => set('children', event.target.value)} />
                </div>
              </div>

              <details className="rounded-xl border border-gray-200 p-4">
                <summary className="cursor-pointer text-sm font-medium text-gray-800">Optional resource request</summary>
                <p className="mb-3 mt-2 text-xs text-amber-800">This request is provisional. Shared availability across Day Use and Events is not confirmed on this version. Selecting a resource does not add a charge; resource use is included in the activity price unless you add a separately priced Extra.</p>
                <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Request one resource</label>
                    <select aria-label="Request one resource" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm bg-white" value={form.resource_key} onChange={(event) => handleResourceChange(event.target.value)}>
                      <option value="">No resource requested</option>
                      {resources.map((resource) => <option key={resource.key} value={resource.key}>{resource.name}</option>)}
                    </select>
                  </div>
                </div>
              </details>

              <details className="rounded-xl border border-cyan-200 bg-cyan-50 p-4">
                <summary className="cursor-pointer text-sm font-semibold text-cyan-900">Optional pricing overrides and deposit</summary>
              <div className="rounded-xl border border-cyan-200 bg-cyan-50 p-4">
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-cyan-900">Pricing</h3>
                    <p className="text-xs text-cyan-800">Choose how this walk-in activity is charged.</p>
                  </div>
                  {endTime && <span className="text-xs font-medium text-cyan-700">Ends at {endTime}</span>}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Pricing Mode</label>
                    <select aria-label="Pricing mode" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm bg-white" value={form.pricing_mode} onChange={(event) => set('pricing_mode', event.target.value)}>
                      {DAY_USE_PRICING_MODES.map((mode) => <option key={mode} value={mode}>{PRICING_MODE_LABELS[mode]}</option>)}
                    </select>
                  </div>
                  {normalizedPricingMode === 'per_person' && (
                    <>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Adult Fee ({currency})</label>
                        <input type="number" step="0.01" min="0" aria-label="Adult fee" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={form.fee_per_adult} onChange={(event) => set('fee_per_adult', event.target.value)} />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Child Fee ({currency})</label>
                        <input type="number" step="0.01" min="0" aria-label="Child fee" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={form.fee_per_child} onChange={(event) => set('fee_per_child', event.target.value)} />
                      </div>
                    </>
                  )}
                  {normalizedPricingMode === 'flat' && (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Flat Fee ({currency})</label>
                      <input type="number" step="0.01" min="0" aria-label="Flat fee" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={form.flat_fee} onChange={(event) => set('flat_fee', event.target.value)} />
                    </div>
                  )}
                  {normalizedPricingMode === 'hourly' && (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Hourly Rate ({currency})</label>
                      <input type="number" step="0.01" min="0" aria-label="Hourly rate" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={form.hourly_rate} onChange={(event) => set('hourly_rate', event.target.value)} />
                    </div>
                  )}
                  {normalizedPricingMode === 'package' && (
                    <>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Package Name</label>
                        <input className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" aria-label="Package name" value={form.package_name} onChange={(event) => set('package_name', event.target.value)} />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Package Fee ({currency})</label>
                        <input type="number" step="0.01" min="0" aria-label="Package fee" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={form.package_fee} onChange={(event) => set('package_fee', event.target.value)} />
                      </div>
                    </>
                  )}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Deposit ({currency})</label>
                    <input type="number" step="0.01" min="0" disabled={form.payment_method === CHARGE_TO_BOOKING_PAYMENT} aria-label="Deposit amount" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm disabled:bg-gray-100 disabled:text-gray-500" value={form.deposit_amount} onChange={(event) => set('deposit_amount', event.target.value)} />
                    {form.payment_method === CHARGE_TO_BOOKING_PAYMENT && (
                      <p className="mt-1 text-xs text-amber-700">A deposit must be cleared before the booking can own this charge.</p>
                    )}
                  </div>
                </div>
              </div>
              </details>

              <details className="rounded-xl border border-amber-200 bg-amber-50 p-4">
                <summary className="cursor-pointer text-sm font-semibold text-amber-900">Optional extras</summary>
              <div className="mt-3">
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-amber-900">Optional extras</h3>
                    <p className="text-xs text-amber-800">Package bundles preload here automatically. Stock-linked extras come only from Others inventory.</p>
                  </div>
                  <button type="button" onClick={addExtra} className="text-xs font-medium text-amber-900 hover:underline">
                    + Add extra
                  </button>
                </div>
                <div className="space-y-3">
                  {form.extras.map((extra) => (
                    <div key={extra.id} className="grid grid-cols-[1.2fr_1.2fr_0.6fr_0.8fr_auto] gap-3 items-end">
                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">Inventory item</label>
                        <select className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm bg-white" value={extra.inventory_item_id} onChange={(event) => updateExtra(extra.id, { inventory_item_id: event.target.value })}>
                          <option value="">Custom / not stock-linked</option>
                          {inventoryItems.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name} ({Number(item.current_stock || 0)} {item.unit || 'unit'})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">Item name</label>
                        <input className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={extra.name} onChange={(event) => updateExtra(extra.id, { name: event.target.value })} placeholder="e.g. Firewood bundle" />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">Qty</label>
                        <input type="number" min="0" step="0.1" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={extra.quantity} onChange={(event) => updateExtra(extra.id, { quantity: event.target.value })} />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">Unit price</label>
                        <input type="number" min="0" step="0.01" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" value={extra.unit_price} onChange={(event) => updateExtra(extra.id, { unit_price: event.target.value })} />
                      </div>
                      <button type="button" onClick={() => removeExtra(extra.id)} className="h-10 w-10 rounded-lg border border-amber-200 text-amber-700 hover:bg-amber-100">
                        <Trash2 size={14} className="mx-auto" />
                      </button>
                    </div>
                  ))}
                  {form.extras.length === 0 && (
                    <div className="text-sm text-amber-800 flex items-center gap-2">
                      <Flame size={14} />
                      No extras added for this visit.
                    </div>
                  )}
                </div>
              </div>
              </details>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Payment Method</label>
                  <select aria-label="Payment method" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500 bg-white" value={form.payment_method} onChange={(event) => {
                    const value = event.target.value
                    set('payment_method', value)
                    if (value === CHARGE_TO_BOOKING_PAYMENT) {
                      setChargeToBooking(true)
                    } else {
                      setChargeToBooking(false)
                      setSelectedBookingId('')
                    }
                  }}>
                    {PAYMENT_METHODS.map((method) => <option key={method}>{method}</option>)}
                    <option value={CHARGE_TO_BOOKING_PAYMENT}>{CHARGE_TO_BOOKING_PAYMENT}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Service Notes</label>
                  <input aria-label="Service notes" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500" placeholder="Setup, equipment, or staffing notes..." value={form.service_notes} onChange={(event) => set('service_notes', event.target.value)} />
                </div>
              </div>

              {form.payment_method === CHARGE_TO_BOOKING_PAYMENT && (
              <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 space-y-2">
                <p className="text-sm font-medium text-gray-700">Charge this entry to a booking</p>
                <input aria-label="Search bookings for this charge" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm" placeholder="Search guest name or booking number" value={bookingSearch} onChange={(event) => setBookingSearch(event.target.value)} />
                {!selectedBooking && (
                  <div className="max-h-40 overflow-y-auto space-y-1">
                    {bookableBookings.slice(0, 20).map((b) => (
                      <button type="button" key={b.id} onClick={() => setSelectedBookingId(b.id)} className="w-full text-left rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm hover:bg-gray-50">
                        {b.customer_name || b.guest_name} · {b.room_number || b.room_name} · {b.check_in} → {b.check_out} · {b.booking_number || b.id} · balance {b.balance_due || 0}
                      </button>
                    ))}
                    {bookableBookings.length === 0 && <p className="text-xs text-gray-500">No confirmed or checked-in bookings match.</p>}
                  </div>
                )}
                {selectedBooking && (
                  <div className="rounded-lg border border-cyan-200 bg-cyan-50 px-3 py-2 text-sm text-cyan-900 flex items-center justify-between">
                    <span>{selectedBooking.customer_name || selectedBooking.guest_name} · {selectedBooking.booking_number || selectedBooking.id}</span>
                    <button type="button" onClick={() => setSelectedBookingId('')} className="text-xs text-cyan-700 hover:underline">Change</button>
                  </div>
                )}
              </div>
              )}

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">General Notes</label>
                <input aria-label="General notes" className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500" placeholder="Optional notes..." value={form.notes} onChange={(event) => set('notes', event.target.value)} />
              </div>

              <div className="bg-cyan-50 border border-cyan-200 rounded-lg px-4 py-3 flex items-center justify-between">
                <div>
                  <p className="text-sm text-cyan-700">Entry total</p>
                  <p className="text-xs text-cyan-600">
                    Base {currency}{baseTotal.toFixed(2)} + Extras {currency}{extrasTotal.toFixed(2)} - Deposit {currency}{depositAmount.toFixed(2)}
                  </p>
                </div>
                <div className="text-right">
                  <span className="text-lg font-bold text-cyan-800">{currency}{previewTotal.toFixed(2)}</span>
                  <p className="text-xs text-cyan-700">Balance {currency}{previewBalance.toFixed(2)}</p>
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button type="button" onClick={() => setShowForm(false)} className="px-4 py-2.5 text-sm font-medium text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors">
                  Cancel
                </button>
                <button type="submit" disabled={saving} className="px-5 py-2.5 text-sm font-medium bg-cyan-600 hover:bg-cyan-700 disabled:opacity-60 text-white rounded-lg transition-colors">
                  {saving ? 'Saving...' : 'Add Entry'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {chargeDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="dayuse-charge-dialog-title"
            onKeyDown={(event) => { if (event.key === 'Escape' && !chargeActionBusy) setChargeDialog(null) }}
            className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 id="dayuse-charge-dialog-title" className="text-lg font-bold text-gray-900">
                {chargeDialog.kind === 'clear-voided' ? 'Clear Voided Charge Link' : 'Clear Pending Booking Charge'}
              </h2>
              <button type="button" onClick={() => setChargeDialog(null)} disabled={chargeActionBusy} aria-label="Close the charge dialog" className="text-gray-400 hover:text-gray-600"><X size={18} /></button>
            </div>
            <p className="mt-2 text-sm text-gray-600">
              {chargeDialog.charge.guestName ? `${chargeDialog.charge.guestName} · ` : ''}
              {chargeDialog.charge.date || ''} · booking {chargeDialog.charge.bookingNumber || 'unknown'} · {currency}{Number(chargeDialog.charge.total || 0).toFixed(2)}
            </p>

            {chargeDialog.kind === 'clear-voided' ? (
              <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                Confirm the Day Use charge of {currency}{Number(chargeDialog.charge.total || 0).toFixed(2)} on booking {chargeDialog.charge.bookingNumber || 'unknown'} was voided in Bookings → Charges. Clearing only removes the link from this entry; it does not reverse money.
              </div>
            ) : (
              <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                Before clearing, open Bookings → Charges for booking {chargeDialog.charge.bookingNumber || 'unknown'} and confirm no Day Use charge of {currency}{Number(chargeDialog.charge.total || 0).toFixed(2)} exists. Retrying is safer: it uses the same reference and cannot post a second charge.
              </div>
            )}

            <div className="mt-4 space-y-4">
              <div>
                  <label htmlFor="dayuse-recovery-tender" className="block text-sm font-medium text-gray-700 mb-1">How was this entry actually paid?</label>
                <select
                  id="dayuse-recovery-tender"
                  className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm bg-white"
                  value={chargeDialog.tender}
                  onChange={(event) => setChargeDialog((prev) => prev ? { ...prev, tender: event.target.value } : prev)}
                >
                  {PAYMENT_METHODS.map((method) => <option key={method}>{method}</option>)}
                </select>
                <p className="mt-1 text-xs text-gray-500">This replaces the internal pending tender on the entry.</p>
              </div>
              <label className="inline-flex items-start gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={chargeDialog.confirmed}
                  onChange={(event) => setChargeDialog((prev) => prev ? { ...prev, confirmed: event.target.checked } : prev)}
                />
                <span>
                  {chargeDialog.kind === 'clear-voided'
                    ? 'I voided this charge in Bookings → Charges.'
                    : 'I checked Bookings → Charges and no charge exists for this entry.'}
                </span>
              </label>
            </div>

            <div className="mt-6 flex justify-end gap-3">
              <button onClick={() => setChargeDialog(null)} disabled={chargeActionBusy} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-60">Cancel</button>
              <button
                onClick={confirmChargeDialog}
                disabled={chargeActionBusy || !chargeDialog.confirmed || !chargeDialog.tender}
                className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
              >
                <AlertTriangle size={14} /> {chargeActionBusy ? 'Clearing...' : chargeDialog.kind === 'clear-voided' ? 'Clear Link' : 'Clear Pending'}
              </button>
            </div>
          </div>
        </div>
      )}

      {settleModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="dayuse-settle-title"
            onKeyDown={(event) => { if (event.key === 'Escape' && !settling) setSettleModal(null) }}
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 id="dayuse-settle-title" className="text-lg font-bold text-gray-900">Settle Day Use Balance</h2>
              <button type="button" onClick={() => setSettleModal(null)} aria-label="Close the settle dialog" className="text-gray-400 hover:text-gray-600"><X size={18} /></button>
            </div>
            <p className="mt-2 text-sm text-gray-600">{settleModal.guest_name} still owes {currency}{Number(settleModal.balance_due || 0).toFixed(2)}.</p>
            <div className="mt-4 space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Payment Method</label>
                <select className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm bg-white" value={settleMethod} onChange={(event) => setSettleMethod(event.target.value)}>
                  {PAYMENT_METHODS.map((method) => <option key={method}>{method}</option>)}
                </select>
              </div>
              <label className="inline-flex items-center gap-2 text-sm text-gray-700">
                <input type="checkbox" checked={settleMarkCompleted} onChange={(event) => setSettleMarkCompleted(event.target.checked)} />
                Mark the entry as completed after payment
              </label>
            </div>
            <div className="mt-6 flex justify-end gap-3">
              <button onClick={() => setSettleModal(null)} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">Cancel</button>
              <button onClick={handleSettleBalance} disabled={settling} className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-60">
                <CheckCircle2 size={14} /> {settling ? 'Saving...' : 'Settle Balance'}
              </button>
            </div>
          </div>
        </div>
      )}

      {slipEntry && (
        <>
          <div className="fixed inset-0 bg-black/60 z-50 no-print" />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 print:static print:block print:p-0">
            <div className="w-full max-w-3xl rounded-2xl bg-white shadow-2xl print:max-w-none print:rounded-none print:shadow-none">
              <div className="flex items-center justify-between border-b border-gray-200 px-6 py-4 no-print">
                <div>
                  <h2 className="text-lg font-bold text-gray-900">Day Use Slip</h2>
                  <p className="text-sm text-gray-500">Printable or shareable summary for this walk-in visit.</p>
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={handleSaveSlipPDF} disabled={slipSaving} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
                    <Download size={14} /> {slipSaving ? 'Saving...' : 'Save PDF'}
                  </button>
                  <button onClick={async () => {
                    const result = /** @type {DayUseActionResultExpectedView} */ (await window.api.receipts.printCurrent?.({ silent: false }).catch((err) => ({ success: false, error: err?.message })))
                    if (!result?.success) alert(result?.error || 'Print could not be started.')
                  }} className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-semibold text-white hover:bg-cyan-700">
                    <Printer size={14} /> Print
                  </button>
                  <button onClick={handleSlipWhatsApp} className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-100">
                    <MessageCircle size={14} /> WhatsApp
                  </button>
                  <button onClick={handleSlipEmail} className="inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50">
                    <Mail size={14} /> Email
                  </button>
                  <button onClick={() => setSlipEntry(null)} className="rounded-lg p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100">
                    <X size={18} />
                  </button>
                </div>
              </div>

              <div className="p-8 print:p-8">
                <div className="text-center border-b border-dashed border-gray-300 pb-6">
                  <p className="text-xs uppercase tracking-[0.25em] text-cyan-700 font-semibold">Day Use Slip</p>
                  <h1 className="mt-2 text-3xl font-black text-gray-900">{settings?.lodge_name || settings?.company_name || 'Lodge'}</h1>
                    <p className="mt-2 text-sm text-gray-500">{buildSlipReference(slipEntry)} · {/** The existing normalizer preserves malformed-entry behavior; this expected view does not validate the row.
                     * @type {string}
                     */ (normalizeDayUseReportRow(slipEntry).date)}</p>
                </div>
                <div className="mt-6 grid gap-6 md:grid-cols-2">
                  <div className="space-y-3">
                    <div>
                      <p className="text-xs uppercase tracking-[0.18em] text-gray-500">Guest</p>
                      <p className="mt-1 text-lg font-semibold text-gray-900">{slipEntry.guest_name || 'Walk-in'}</p>
                      {slipEntry.phone && <p className="text-sm text-gray-500">{slipEntry.phone}</p>}
                    </div>
                    <div>
                      <p className="text-xs uppercase tracking-[0.18em] text-gray-500">Activity</p>
                      <p className="mt-1 text-base font-semibold text-gray-900">{slipEntry.template_name || getDayUseActivityLabel(slipEntry)}</p>
                      <p className="text-sm text-gray-500">{getDayUseAccessSummary(slipEntry)}</p>
                    </div>
                    <div>
                      <p className="text-xs uppercase tracking-[0.18em] text-gray-500">Timing</p>
                      <p className="mt-1 text-sm text-gray-700">
                        {slipEntry.start_time ? `${slipEntry.start_time}${slipEntry.end_time ? ` - ${slipEntry.end_time}` : ''}` : 'Time not recorded'}
                        {Number(slipEntry.duration_hours || 0) > 0 ? ` · ${Number(slipEntry.duration_hours || 0)}h` : ''}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs uppercase tracking-[0.18em] text-gray-500">Resource</p>
                      <p className="mt-1 text-sm text-gray-700">{slipEntry.resource_name || 'No assigned resource'}</p>
                    </div>
                  </div>
                  <div className="rounded-2xl border border-cyan-200 bg-cyan-50 p-5">
                    <div className="flex items-center justify-between">
                      <span className="text-sm text-cyan-800">Total</span>
                      <span className="text-xl font-bold text-cyan-900">{currency}{Number(slipEntry.total || 0).toFixed(2)}</span>
                    </div>
                    <div className="mt-3 flex items-center justify-between">
                      <span className="text-sm text-cyan-800">Deposit</span>
                      <span className="font-semibold text-cyan-900">{currency}{Number(slipEntry.deposit_amount || 0).toFixed(2)}</span>
                    </div>
                    <div className="mt-2 flex items-center justify-between">
                      <span className="text-sm text-cyan-800">Balance Due</span>
                      <span className="font-semibold text-violet-700">{currency}{Number(slipEntry.balance_due || 0).toFixed(2)}</span>
                    </div>
                    <div className="mt-2 flex items-center justify-between">
                      <span className="text-sm text-cyan-800">Payment Method</span>
                      <span className="font-semibold text-cyan-900">{describeDayUseChargeMarker(slipEntry.payment_method) || 'Tender unavailable'}</span>
                    </div>
                    <div className="mt-2 flex items-center justify-between">
                      <span className="text-sm text-cyan-800">Status</span>
                      <span className="font-semibold text-cyan-900">{formatDayUseStatus(slipEntry.status)}</span>
                    </div>
                  </div>
                </div>
                {Array.isArray(slipEntry.extras) && slipEntry.extras.length > 0 && (
                  <div className="mt-6">
                    <p className="text-xs uppercase tracking-[0.18em] text-gray-500">Extras</p>
                    <div className="mt-3 overflow-hidden rounded-2xl border border-gray-200">
                      {slipEntry.extras.map((extra, index) => (
                        <div key={`slip-extra-${index}`} className="flex items-center justify-between border-b last:border-b-0 border-gray-100 px-4 py-3 text-sm">
                          <span className="text-gray-700">{extra.name} x{Number(extra.quantity || 0)}</span>
                          <span className="font-medium text-gray-900">{currency}{(Number(extra.quantity || 0) * Number(extra.unit_price || 0)).toFixed(2)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {(slipEntry.service_notes || slipEntry.notes) && (
                  <div className="mt-6 grid gap-4 md:grid-cols-2">
                    <div>
                      <p className="text-xs uppercase tracking-[0.18em] text-gray-500">Service Notes</p>
                      <p className="mt-2 text-sm text-gray-700">{slipEntry.service_notes || 'No service notes.'}</p>
                    </div>
                    <div>
                      <p className="text-xs uppercase tracking-[0.18em] text-gray-500">General Notes</p>
                      <p className="mt-2 text-sm text-gray-700">{slipEntry.notes || 'No notes.'}</p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
