// @ts-check
/** @type {Readonly<Record<string, string>>} */
const ACTIVITY_LABELS = {
  pool: 'Pool access',
  facility: 'Facility Access',
  braai: 'Braai / barbecue',
  mixed: 'Mixed day use'
};
/** @type {Readonly<Record<string, string>>} */
const STATUS_LABELS = {
  reserved: 'Reserved',
  checked_in: 'Checked in',
  active: 'Active',
  completed: 'Completed',
  cancelled: 'Cancelled'
};

/** @param {unknown} [entry] */
export function getDayUseActivityLabel(entry = {}) {
  const fields = recordFields(entry)
  const customName = String(fields.template_name || (/** @type {Record<string, unknown>} */ (entry))?.name || '').trim()
  if (customName) return customName
  const explicitLabel = ACTIVITY_LABELS[String(fields.activity_type || '').trim().toLowerCase()];
  if (explicitLabel && fields.includes_pool !== false && fields.includes_facility_access !== false && fields.includes_braai !== false) return explicitLabel;
  if (fields.includes_pool === true) return ACTIVITY_LABELS.pool;
  if (fields.includes_braai === true) return ACTIVITY_LABELS.braai;
  if (fields.includes_facility_access === true) return ACTIVITY_LABELS.facility;
  return 'Day use';
}

/** @param {unknown} [entry] */
export function getDayUseAccessSummary(entry = {}) {
  const fields = recordFields(entry)
  const labels = [];
  if (fields.includes_pool === true) labels.push('Pool');
  if (fields.includes_facility_access === true) labels.push('Facility');
  if (fields.includes_braai === true) labels.push('Braai');
  return labels.length > 0 ? labels.join(', ') : String(fields.template_name || fields.name || '').trim() || getDayUseActivityLabel(entry);
}

/** @param {unknown} [extras] */
export function summarizeDayUseExtras(extras = []) {
  const rows = (/** @type {unknown[]} */ (Array.isArray(extras) ? extras : []))
    .map((extra) => {
      const fields = recordFields(extra)
      const name = String(fields.name || '').trim();
      const quantity = Number(fields.quantity || 0);
      if (!name || quantity <= 0) return '';
      return `${name} x${quantity}`;
    })
    .filter(Boolean);
  return rows.join(', ');
}

/** @param {unknown} [value] */
export function formatDayUseStatus(value = '') {
  return STATUS_LABELS[String(value || '').trim().toLowerCase()] || 'Checked in';
}

/** @param {unknown} [entry] */
export function normalizeDayUseReportRow(entry = {}) {
  const fields = recordFields(entry)
  const guest = fields.guest_name || fields.customer_name || fields.walk_in_name || 'Walk-in';
  const extras = Array.isArray(fields.extras) ? fields.extras : [];
  return {
    date: fields.date || String(fields.created_at || '').slice(0, 10) || '',
    guest,
    activityType: String(fields.activity_type || 'pool'),
    activityLabel: getDayUseActivityLabel(entry),
    accessSummary: getDayUseAccessSummary(entry),
    adults: Number(fields.adults || 0),
    children: Number(fields.children || 0),
    templateName: fields.template_name || '',
    status: String(fields.status || 'checked_in'),
    statusLabel: formatDayUseStatus(fields.status),
    startTime: fields.start_time || '',
    endTime: fields.end_time || '',
    durationHours: Number(fields.duration_hours || 0),
    pricingMode: String(fields.pricing_mode || 'per_person'),
    packageName: fields.package_name || '',
    extrasSummary: summarizeDayUseExtras(extras),
    extrasTotal: Number(fields.extras_total || 0),
    depositAmount: Number(fields.deposit_amount || 0),
    balanceDue: Number(fields.balance_due || 0),
    resourceName: fields.resource_name || '',
    resourceType: fields.resource_type || '',
    serviceNotes: fields.service_notes || '',
    total: Number(fields.total || fields.total_amount || fields.amount || 0),
    paymentMethod: fields.payment_method || '',
    notes: fields.notes || ''
  };
}

/** @param {unknown} entry */
export function isDayUseChargedToBooking(entry) {
  const fields = recordFields(entry)
  return String(fields.payment_method || '').trim().toLowerCase() === 'charge to booking'
}

/** Conservative local report projection; this is not an authoritative ledger total. @param {unknown} entry */
export function isDayUseRevenueProjectionEligible(entry) {
  const fields = recordFields(entry)
  const status = String(fields.status || '').trim().toLowerCase()
  const tender = String(fields.payment_method || '').trim().toLowerCase()
  if (status === 'cancelled' || tender.startsWith('charge to booking')) return false
  if (['pending', 'queued', 'unknown', 'uncertain', 'failed', 'voided'].includes(String(fields._booking_charge_state || '').trim().toLowerCase())) return false
  return true
}

/** Operational counts and conservative value estimates for the selected rows.
 * Callers own period selection; this never derives cash receipts from visits.
 * @param {unknown[]} entries
 */
export function buildDayUseReportInsights(entries) {
  /** @type {Map<string, {label: string, count: number, revenue: number}>} */
  const templates = new Map()
  /** @type {Map<string, {label: string, count: number, revenue: number}>} */
  const resources = new Map()
  /** @type {Map<string, {label: string, quantity: number, revenue: number}>} */
  const extras = new Map()
  /** @type {{id: unknown, guest: unknown, template: string, balance: number, date: unknown}[]} */
  const balances = []
  for (const entry of entries) {
    const fields = recordFields(entry)
    const row = normalizeDayUseReportRow(entry)
    if (row.status.toLowerCase() === 'cancelled') continue
    const eligible = isDayUseRevenueProjectionEligible(entry)
    const templateKey = String(row.templateName || row.activityLabel)
    const template = templates.get(templateKey) || { label: templateKey, count: 0, revenue: 0 }
    template.count += 1
    if (eligible) template.revenue += row.total
    templates.set(templateKey, template)
    if (row.resourceName) {
      const key = String(row.resourceName)
      const resource = resources.get(key) || { label: key, count: 0, revenue: 0 }
      resource.count += 1
      if (eligible) resource.revenue += row.total
      resources.set(key, resource)
    }
    for (const extra of Array.isArray(fields.extras) ? fields.extras : []) {
      const item = recordFields(extra)
      const key = String(item.name || '').trim()
      if (!key) continue
      const summary = extras.get(key) || { label: key, quantity: 0, revenue: 0 }
      summary.quantity += Number(item.quantity || 0)
      if (eligible) summary.revenue += Number(item.quantity || 0) * Number(item.unit_price || 0)
      extras.set(key, summary)
    }
    if (eligible && row.balanceDue > 0) balances.push({ id: fields.id, guest: row.guest, template: templateKey, balance: row.balanceDue, date: row.date })
  }
  return {
    templates: Array.from(templates.values()).sort((a, b) => b.revenue - a.revenue),
    resources: Array.from(resources.values()).sort((a, b) => b.count - a.count || b.revenue - a.revenue),
    extras: Array.from(extras.values()).sort((a, b) => b.quantity - a.quantity || b.revenue - a.revenue),
    balances: balances.sort((a, b) => b.balance - a.balance)
  }
}

/**
 * Stable identity for an activity on an entry or a saved template.
 *
 * Filters and capacity checks must compare the activity identity, not the
 * legacy `activity_type` bucket (`pool | facility | braai | mixed`), which is
 * shared by every custom activity. The saved template key wins; otherwise the
 * normalised free-text name identifies the activity.
 *
 * @param {unknown} entry
 * @returns {string}
 */
export function getDayUseActivityIdentity(entry) {
  const fields = recordFields(entry)
  const key = String(fields.template_key || '').trim().toLowerCase()
  if (key) return `key:${key}`
  const name = String(fields.template_name || '').trim().toLowerCase()
  if (name) return `name:${name}`
  const type = String(fields.activity_type || '').trim().toLowerCase()
  return type ? `type:${type}` : ''
}

/** Whether two entries/templates describe the same activity. @param {unknown} a @param {unknown} b */
export function isSameDayUseActivity(a, b) {
  const left = getDayUseActivityIdentity(a)
  const right = getDayUseActivityIdentity(b)
  if (!left || !right) return false
  if (left === right) return true
  // A saved template (key) and a historical row (name only) can still match
  // when their free-text names agree.
  const leftName = String(recordFields(a).template_name || '').trim().toLowerCase()
  const rightName = String(recordFields(b).template_name || '').trim().toLowerCase()
  return !!leftName && leftName === rightName
}

/** @param {unknown} value @returns {Record<string, unknown>} */
function recordFields(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
    ? /** @type {Record<string, unknown>} */ (value)
    : {}
}
