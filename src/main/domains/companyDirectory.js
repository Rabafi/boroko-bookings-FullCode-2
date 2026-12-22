// CC07/CC08 company-directory core, extracted from admin.js so the paging
// and evidence-pack logic is unit-testable without the Electron-coupled
// domain import chain (same pattern as commandCentralAuthorization.js).
// admin.js owns the concrete settings selects/normalizer and injects them;
// this module owns query construction, paging math, fallbacks and the
// redacted evidence projection.

const COMPANY_PAGE_SORTS = new Set(['updated_at', 'lodge_name', 'company_name', 'trial_started_at', 'city', 'email', 'lodge_id']);
const COMPANY_PAGE_DATE_SORTS = new Set(['updated_at', 'trial_started_at']);

/** @param {unknown} value @param {number} fallback @param {number} min @param {number} max */
function clampPageInteger(value, fallback, min, max) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/** @param {string} value */
function escapeCompaniesIlikePattern(value) {
  return `%${String(value).replace(/[\\%_,()]/g, (ch) => `\\${ch}`)}%`;
}

/**
 * @typedef {{fullSelect: string, legacySelect: string, minimalSelect: string,
 *   normalizeRow: (row: Record<string, unknown>) => Record<string, unknown>,
 *   isSettingsColumnError: (error: {message?: unknown, details?: unknown}|null|undefined) => boolean}} CompanyDirectoryDeps
 */

/**
 * One server-side page of the company directory with an exact total.
 * Stable ordering is the requested sort plus a lodge_id tie-break, so equal
 * names/timestamps can never drift between pages. No schema change: reads
 * the existing settings rows through the injected select fallbacks, with
 * count:'exact' + range instead of limit(1000).
 * @param {Record<string, unknown>} db
 * @param {{page?: unknown, pageSize?: unknown, page_size?: unknown, search?: unknown, deleted?: unknown, sort?: unknown, direction?: unknown}} [params]
 * @param {CompanyDirectoryDeps} deps
 */
export async function loadCompaniesPage(db, params = {}, deps) {
  const page = clampPageInteger(params.page, 1, 1, 100000);
  const pageSize = clampPageInteger(params.pageSize ?? params.page_size, 25, 1, 100);
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const search = String(params.search || '').trim().slice(0, 100);
  const deleted = params.deleted === true;
  const requestedSort = String(params.sort || '');
  const sortColumn = COMPANY_PAGE_SORTS.has(requestedSort) ? requestedSort : 'updated_at';
  const ascending = params.direction === 'asc'
    ? true
    : params.direction === 'desc'
      ? false
      : !COMPANY_PAGE_DATE_SORTS.has(sortColumn);
  /** @param {string} selectClause @param {string} orderColumn @param {boolean} orderAscending */
  const buildQuery = (selectClause, orderColumn, orderAscending) => {
    let query = db.from('settings').select(selectClause, { count: 'exact' }).eq('deleted', deleted);
    if (search) {
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(search)) {
        query = query.eq('lodge_id', search);
      } else {
        const pattern = escapeCompaniesIlikePattern(search);
        query = query.or(`lodge_name.ilike.${pattern},company_name.ilike.${pattern}`);
      }
    }
    return query
      .order(orderColumn, { ascending: orderAscending })
      .order('lodge_id', { ascending: true })
      .range(from, to);
  };
  const legacySortColumn = COMPANY_PAGE_SORTS.has(sortColumn) && sortColumn !== 'city' && sortColumn !== 'email' ? sortColumn : 'lodge_name';
  const attempts = [
    () => buildQuery(deps.fullSelect, sortColumn, ascending),
    () => buildQuery(deps.legacySelect, legacySortColumn, ascending),
    () => buildQuery(deps.minimalSelect, sortColumn === 'lodge_id' ? 'lodge_id' : 'lodge_name', sortColumn === 'lodge_id' ? ascending : true),
    () => buildQuery('*', sortColumn, ascending)
  ];
  let lastError = null;
  for (const attempt of attempts) {
    const { data, count, error } = await attempt();
    if (!error) {
      const companies = (data || [])
        .map(deps.normalizeRow)
        .filter((company) => company.lodge_id);
      const total = count === null || count === undefined ? companies.length : Number(count);
      return {
        companies,
        total,
        total_exact: count !== null && count !== undefined,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        sort: sortColumn,
        direction: ascending ? 'asc' : 'desc',
        deleted,
        search: search || null
      };
    }
    lastError = error;
    if (!deps.isSettingsColumnError(error)) break;
  }
  throw new Error(lastError?.message || 'Could not load the Command Central company page.');
}

/**
 * @param {Record<string, unknown>} db @param {string} lodgeId @param {CompanyDirectoryDeps} deps
 */
export async function loadCompanySettingsRow(db, lodgeId, deps) {
  const attempts = [
    () => db.from('settings').select(deps.fullSelect).eq('lodge_id', lodgeId).limit(1),
    () => db.from('settings').select(deps.legacySelect).eq('lodge_id', lodgeId).limit(1),
    () => db.from('settings').select(deps.minimalSelect).eq('lodge_id', lodgeId).limit(1),
    () => db.from('settings').select('*').eq('lodge_id', lodgeId).limit(1)
  ];
  let lastError = null;
  for (const attempt of attempts) {
    const { data, error } = await attempt();
    if (!error) return (data || [])[0] || null;
    lastError = error;
    if (!deps.isSettingsColumnError(error)) break;
  }
  throw new Error(lastError?.message || 'Could not load the company for the evidence pack.');
}

export const EVIDENCE_PACK_LIMITATIONS = [
  'Interim read-only bundle assembled at export time from existing scoped Command Central reads; it is not a Bar-produced support snapshot.',
  'Missing CC08 contract: a Bar-side versioned snapshot producer, a hosted revision store/projection with retained-revision semantics (deliver 6 before 5, replay 6, pause halfway through 7), offline cached-report proof, and wrong-company/tamper rejection for snapshot files.',
  'Generation proves only what Command Central could read at generation time; it does not prove live Bar state.'
];
export const EVIDENCE_PACK_REDACTED_FIELDS = [
  'company.email', 'company.phone', 'ticket.description', 'ticket.messages',
  'activity.actor_email', 'activity.details', 'license_key'
];

/**
 * Pure redacted projection for the CC08 interim evidence pack. Only scoped,
 * support-relevant fields survive; free-text bodies and contact details are
 * deliberately dropped (data minimisation).
 * @param {{company: Record<string, unknown>, stats?: Record<string, unknown>|null, supportTickets?: Array<Record<string, unknown>>, supportSummary?:{total:number,open_count:number,status_counts:Record<string,number>}|null, activityLogs?: Array<Record<string, unknown>>, errors?: Array<{section: string, message: string}>, generatedAt?: string, generatedBy?: string|null}} input
 */
export function buildCompanyEvidencePack(input) {
  const company = input.company;
  const stats = input.stats || null;
  const tickets = Array.isArray(input.supportTickets) ? input.supportTickets : [];
  const openStatuses = new Set(['open', 'acknowledged', 'in_progress']);
  const byStatus = {};
  for (const ticket of tickets) {
    const status = String(ticket.status || 'unknown');
    byStatus[status] = (byStatus[status] || 0) + 1;
  }
  /** @param {Record<string, unknown>|null} source @param {string[]} fields */
  const pick = (source, fields) => {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const field of fields) out[field] = source?.[field] ?? null;
    return out;
  };
  return {
    kind: 'command-central-company-evidence-pack',
    version: 1,
    generated_at: input.generatedAt || new Date().toISOString(),
    generated_by: input.generatedBy || null,
    lodge_id: company.lodge_id,
    redacted_fields: [...EVIDENCE_PACK_REDACTED_FIELDS],
    limitations: [...EVIDENCE_PACK_LIMITATIONS],
    company: pick(company, ['lodge_id', 'lodge_name', 'company_name', 'business_type', 'property_type', 'city', 'country', 'updated_at', 'trial_started_at', 'setup_complete', 'deleted']),
    stats: stats ? pick(stats, ['plan', 'rooms', 'users', 'bookings_30d', 'monthly_confirmed_bookings', 'open_maintenance', 'open_support', 'last_booking_date']) : null,
    support: {
      total: input.supportSummary === undefined ? tickets.length : input.supportSummary?.total ?? null,
      open: input.supportSummary === undefined ? tickets.filter((ticket) => openStatuses.has(String(ticket.status || ''))).length : input.supportSummary?.open_count ?? null,
      by_status: input.supportSummary === undefined ? byStatus : input.supportSummary?.status_counts ?? null,
      recent: tickets.slice(0, 20).map((ticket) => pick(ticket, ['id', 'title', 'status', 'priority', 'category', 'created_at', 'updated_at']))
    },
    recent_activity: (Array.isArray(input.activityLogs) ? input.activityLogs : []).slice(0, 50).map((row) => pick(row, ['action', 'created_at'])),
    errors: Array.isArray(input.errors) ? input.errors : []
  };
}

/**
 * CC08 interim assembly: one scoped settings row, scoped stats/tickets/
 * activity through injected loaders, redacted projection, then an audit
 * record through the injected recorder. Explicitly NOT the revisioned Bar
 * support-snapshot projection (see EVIDENCE_PACK_LIMITATIONS).
 * @param {Record<string, unknown>} db @param {string} targetLodgeId
 * @param {CompanyDirectoryDeps & {
 *   loadStats: (lodgeId: string) => Promise<Record<string, unknown>|null>,
 *   loadSupportPage: (lodgeId: string) => Promise<any>,
 *   loadActivity: (filters: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>,
 *   recordAudit: (lodgeId: string, lodgeName: string|null, action: string, details: Record<string, unknown>) => Promise<unknown>,
 *   generatedBy?: string|null
 * }} deps
 */
export async function loadCompanyEvidencePack(db, targetLodgeId, deps) {
  const row = await loadCompanySettingsRow(db, targetLodgeId, deps);
  if (!row) throw new Error('Company not found in the Command Central directory.');
  const company = deps.normalizeRow(row);
  /** @type {Array<{section: string, message: string}>} */
  const errors = [];
  /** @type {Record<string, unknown>|null} */
  let stats = null;
  try {
    stats = await deps.loadStats(targetLodgeId);
  } catch (error) {
    errors.push({ section: 'stats', message: (/** @type {Error} */ (error))?.message || 'Company statistics unavailable' });
  }
  /** @type {Array<Record<string, unknown>>} */
  let supportTickets = [];
  let supportSummary = null;
  try {
    const page = await deps.loadSupportPage(targetLodgeId);
    supportTickets = page.rows;
    supportSummary = page;
  } catch (error) {
    errors.push({ section: 'support_tickets', message: (/** @type {Error} */ (error))?.message || 'Support tickets unavailable' });
  }
  /** @type {Array<Record<string, unknown>>} */
  let activityLogs = [];
  try {
    activityLogs = await deps.loadActivity({ lodge_id: targetLodgeId, limit: 50 });
  } catch (error) {
    errors.push({ section: 'activity_logs', message: (/** @type {Error} */ (error))?.message || 'Activity logs unavailable' });
  }
  const pack = buildCompanyEvidencePack({
    company,
    stats,
    supportTickets,
    supportSummary,
    activityLogs,
    errors,
    generatedBy: deps.generatedBy || null
  });
  const audit = await deps.recordAudit(targetLodgeId, /** @type {string} */ (company.lodge_name) || null, 'company_evidence_pack_exported', {
    entity_type: 'company',
    entity_id: targetLodgeId,
    section_errors: errors.map((entry) => entry.section)
  });
  return { ...pack, audit };
}
