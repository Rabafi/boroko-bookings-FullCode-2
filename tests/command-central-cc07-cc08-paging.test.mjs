// CC07 backend paging + CC08 interim evidence pack: unit tests over the
// extracted companyDirectory core with a fake Supabase query builder, plus
// source contracts proving admin.js injects the real selects/normalizer
// and the renderer/bridge wiring. (admin.js itself cannot be imported in
// plain node -- its transitive electron chain is why the core lives in
// companyDirectory.js.)
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildCompanyEvidencePack, loadCompaniesPage, loadCompanyEvidencePack } from '../src/main/domains/companyDirectory.js'

const FULL_SELECT = 'lodge_id, lodge_name, company_name, business_type, property_type, operating_profile, city, country, email, phone, updated_at, setup_complete, trial_started_at, deleted'
const LEGACY_SELECT = 'lodge_id, lodge_name, company_name, business_type, updated_at, trial_started_at'
const MINIMAL_SELECT = 'lodge_id, lodge_name, company_name'

/** @param {Record<string, unknown>} row */
function normalizeRow(row) {
  return {
    lodge_id: row.lodge_id ?? null,
    lodge_name: row.lodge_name || row.company_name || 'Unnamed company',
    company_name: row.company_name || row.lodge_name || 'Unnamed company',
    business_type: row.business_type || 'lodge',
    updated_at: row.updated_at || row.trial_started_at || null,
    deleted: row.deleted === true
  }
}

/** @param {{message?: unknown, details?: unknown}|null|undefined} error */
function isSettingsColumnError(error) {
  const message = String(error?.message || error?.details || '').toLowerCase()
  return (message.includes('column') || message.includes('schema cache')) && message.includes('settings')
}

const DEPS = {
  fullSelect: FULL_SELECT,
  legacySelect: LEGACY_SELECT,
  minimalSelect: MINIMAL_SELECT,
  normalizeRow,
  isSettingsColumnError
}

const L = (n) => `00000000-0000-4000-8000-00000000000${n}`

function settingsRow(n, overrides = {}) {
  return {
    lodge_id: L(n),
    lodge_name: `Lodge ${n}`,
    company_name: `Company ${n}`,
    business_type: 'lodge',
    property_type: 'lodge',
    operating_profile: {},
    city: 'Gaborone',
    country: 'Botswana',
    email: `contact${n}@example.test`,
    phone: `+267-7000000${n}`,
    updated_at: '2026-01-01T00:00:00.000Z',
    setup_complete: true,
    trial_started_at: '2026-01-01T00:00:00.000Z',
    deleted: false,
    ...overrides
  }
}

function defaultTables() {
  return {
    settings: [
      settingsRow(1, { lodge_name: 'Alpha Lodge', company_name: 'Alpha Co', updated_at: '2026-01-01T00:00:00.000Z' }),
      settingsRow(2, { lodge_name: 'Beta Lodge', company_name: 'Beta Co', updated_at: '2026-03-01T00:00:00.000Z' }),
      settingsRow(3, { lodge_name: 'Beta Lodge', company_name: 'Beta Two Co', updated_at: '2026-02-01T00:00:00.000Z' }),
      settingsRow(4, { lodge_name: 'Gamma Lodge', company_name: 'Gamma Co', updated_at: '2026-04-01T00:00:00.000Z', deleted: true }),
      settingsRow(5, { lodge_name: 'Delta Lodge', company_name: 'Delta Co', updated_at: '2026-05-01T00:00:00.000Z' }),
      settingsRow(6, { lodge_name: 'Epsilon Lodge', company_name: 'Epsilon Co', updated_at: '2026-05-01T00:00:00.000Z' })
    ],
    support_tickets: [
      { id: 't1', lodge_id: L(1), title: 'Cannot print receipts', description: 'secret ticket body one', status: 'open', priority: 'high', category: 'POS', created_at: '2026-01-02T00:00:00.000Z', updated_at: '2026-01-03T00:00:00.000Z' },
      { id: 't2', lodge_id: L(1), title: 'Locale question', description: 'secret ticket body two', status: 'resolved', priority: 'normal', category: 'General', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' },
      { id: 't3', lodge_id: L(2), title: 'Other lodge ticket', description: 'other secret', status: 'open', priority: 'low', category: 'POS', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' }
    ]
  }
}

function applyOp(row, op) {
  const value = row[op.column]
  if (op.method === 'eq') return value === op.value
  if (op.method === 'neq') return value !== op.value
  if (op.method === 'in') return op.value.includes(value)
  if (op.method === 'gte') return String(value ?? '') >= String(op.value)
  if (op.method === 'lt') return String(value ?? '') < String(op.value)
  if (op.method === 'or') return op.terms.some((term) => term.regex.test(String(row[term.column] ?? '')))
  return true
}

function orTerms(expr) {
  return expr.split(/(?<!\\),/).map((raw) => {
    const match = raw.match(/^([a-z_]+)\.ilike\.(.*)$/)
    if (!match) return null
    const pattern = match[2].replace(/\\(.)/g, (whole, ch) => (ch === '%' || ch === '_' ? `\u0001${ch}` : ch))
    const regexBody = pattern
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\u0001%/g, '%')
      .replace(/\u0001_/g, '_')
      .replace(/%/g, '.*')
      .replace(/_/g, '.')
    return { column: match[1], regex: new RegExp(regexBody, 'i') }
  }).filter(Boolean)
}

class FakeQuery {
  constructor(db, table) {
    this.db = db
    this.table = table
    this.ops = []
    this.orders = []
    this.selectCols = null
    this.selectOpts = null
    this.rangeArgs = null
    this.limitValue = null
    this.orExpr = null
  }
  select(cols, opts = null) { this.selectCols = cols; this.selectOpts = opts; return this }
  eq(column, value) { this.ops.push({ method: 'eq', column, value }); return this }
  neq(column, value) { this.ops.push({ method: 'neq', column, value }); return this }
  in(column, value) { this.ops.push({ method: 'in', column, value }); return this }
  gte(column, value) { this.ops.push({ method: 'gte', column, value }); return this }
  lt(column, value) { this.ops.push({ method: 'lt', column, value }); return this }
  or(expr) { this.ops.push({ method: 'or', terms: orTerms(expr) }); this.orExpr = expr; return this }
  order(column, opts = {}) { this.orders.push([column, opts.ascending !== false]); return this }
  range(from, to) { this.rangeArgs = [from, to]; return this }
  limit(n) { this.limitValue = n; return this }
  then(resolve, reject) {
    return Promise.resolve().then(() => this.db.execute(this)).then(resolve, reject)
  }
}

function createFakeDb({ tables, failSelectsWith = new Set() }) {
  const queries = []
  const db = {
    queries,
    from(table) {
      const query = new FakeQuery(db, table)
      queries.push(query)
      return query
    },
    execute(query) {
      if (query.table === 'settings' && failSelectsWith.has(query.selectCols)) {
        return { data: null, count: null, error: { message: 'column settings.updated_at does not exist' } }
      }
      let rows = (tables[query.table] || []).filter((row) => query.ops.every((op) => applyOp(row, op)))
      for (let i = query.orders.length - 1; i >= 0; i -= 1) {
        const [column, ascending] = query.orders[i]
        rows = [...rows].sort((a, b) => {
          const av = String(a[column] ?? '')
          const bv = String(b[column] ?? '')
          const cmp = av < bv ? -1 : av > bv ? 1 : 0
          return ascending ? cmp : -cmp
        })
      }
      const count = rows.length
      if (query.rangeArgs) rows = rows.slice(query.rangeArgs[0], query.rangeArgs[1] + 1)
      if (query.limitValue !== null && query.limitValue !== undefined) rows = rows.slice(0, query.limitValue)
      const head = Boolean(query.selectOpts?.head)
      return {
        data: head ? null : rows,
        count: query.selectOpts?.count ? count : null,
        error: null
      }
    }
  }
  return db
}

test('CC07 loadCompaniesPage pages server-side with stable sort and lodge tie-break', async () => {
  const fake = createFakeDb({ tables: defaultTables() })
  const page1 = await loadCompaniesPage(fake, { page: 1, pageSize: 2 }, DEPS)
  assert.equal(page1.total, 5, 'archived row excluded by the deleted filter')
  assert.equal(page1.totalPages, 3)
  assert.deepEqual(page1.companies.map((c) => c.lodge_id), [L(5), L(6)], 'updated_at desc, lodge_id asc tie-break')
  const settingsQuery = fake.queries.find((q) => q.table === 'settings')
  assert.equal(settingsQuery.selectOpts.count, 'exact')
  assert.deepEqual(settingsQuery.rangeArgs, [0, 1])
  assert.equal(settingsQuery.limitValue, null, 'paged read must not fall back to a limit(1000) download')
  assert.deepEqual(settingsQuery.orders, [['updated_at', false], ['lodge_id', true]])
  assert.ok(settingsQuery.ops.some((op) => op.method === 'eq' && op.column === 'deleted' && op.value === false))

  const page2 = await loadCompaniesPage(fake, { page: 2, pageSize: 2 }, DEPS)
  assert.deepEqual(page2.companies.map((c) => c.lodge_id), [L(2), L(3)])
  const page3 = await loadCompaniesPage(fake, { page: 3, pageSize: 2 }, DEPS)
  assert.deepEqual(page3.companies.map((c) => c.lodge_id), [L(1)])
})

test('CC07 loadCompaniesPage searches and sorts server-side and clamps paging inputs', async () => {
  const fake = createFakeDb({ tables: defaultTables() })
  const beta = await loadCompaniesPage(fake, { page: 1, pageSize: 25, search: 'beta' }, DEPS)
  assert.equal(beta.total, 2)
  assert.deepEqual(beta.companies.map((c) => c.lodge_id), [L(2), L(3)])
  const searched = fake.queries.filter((q) => q.table === 'settings').at(-1)
  assert.match(searched.orExpr, /lodge_name\.ilike\.%beta%/)
  assert.match(searched.orExpr, /company_name\.ilike\.%beta%/)

  const archived = await loadCompaniesPage(fake, { deleted: true }, DEPS)
  assert.equal(archived.total, 1)
  assert.equal(archived.companies[0].lodge_id, L(4))

  const exactId = await loadCompaniesPage(fake, { search: L(2) }, DEPS)
  assert.deepEqual(exactId.companies.map((c) => c.lodge_id), [L(2)])

  const byName = await loadCompaniesPage(fake, { sort: 'lodge_name', direction: 'asc', pageSize: 3 }, DEPS)
  assert.deepEqual(byName.companies.map((c) => c.lodge_name), ['Alpha Lodge', 'Beta Lodge', 'Beta Lodge'])
  assert.deepEqual(byName.companies.map((c) => c.lodge_id), [L(1), L(2), L(3)], 'same-name rows keep lodge_id order')

  const clamped = await loadCompaniesPage(fake, { page: 0, pageSize: 500 }, DEPS)
  assert.equal(clamped.page, 1)
  assert.equal(clamped.pageSize, 100)
})

test('CC07 loadCompaniesPage falls back through select variants on a settings column error', async () => {
  const fake = createFakeDb({ tables: defaultTables(), failSelectsWith: new Set([FULL_SELECT]) })
  const result = await loadCompaniesPage(fake, { page: 1, pageSize: 2 }, DEPS)
  assert.equal(result.total, 5)
  assert.equal(result.companies.length, 2)
  const settingsAttempts = fake.queries.filter((q) => q.table === 'settings')
  assert.equal(settingsAttempts.length, 2, 'full select refused, legacy select served the page')
  assert.equal(settingsAttempts[1].selectCols, LEGACY_SELECT)
})

test('CC08 evidence pack builder redacts contact/free-text fields and states its limits', () => {
  const pack = buildCompanyEvidencePack({
    company: {
      lodge_id: L(1),
      lodge_name: 'Alpha Lodge',
      company_name: 'Alpha Co',
      business_type: 'lodge',
      property_type: 'lodge',
      city: 'Gaborone',
      country: 'Botswana',
      email: 'contact1@example.test',
      phone: '+267-70000001',
      updated_at: '2026-01-01T00:00:00.000Z',
      trial_started_at: null,
      setup_complete: true,
      deleted: false,
      license_key: 'BB-SECRET-KEY'
    },
    stats: { plan: 'Starter', rooms: 2, users: 1, bookings_30d: 2, open_support: 1, expenses_30d: 999 },
    supportTickets: [
      { id: 't1', title: 'Printer down', description: 'secret body', status: 'open', priority: 'high', category: 'POS', created_at: '2026-01-02T00:00:00.000Z', updated_at: null, messages: [{ body: 'secret message' }] }
    ],
    activityLogs: [{ action: 'company_archived', actor_email: 'admin@example.test', details: { secret: 1 }, created_at: '2026-01-05T00:00:00.000Z' }],
    generatedAt: '2026-01-06T00:00:00.000Z',
    generatedBy: 'admin@example.test'
  })
  assert.equal(pack.kind, 'command-central-company-evidence-pack')
  assert.equal(pack.support.total, 1)
  assert.equal(pack.support.open, 1)
  assert.equal('email' in pack.company, false)
  assert.equal('phone' in pack.company, false)
  assert.equal('description' in pack.support.recent[0], false)
  assert.deepEqual(Object.keys(pack.recent_activity[0]).sort(), ['action', 'created_at'])
  const serialized = JSON.stringify(pack)
  assert.doesNotMatch(serialized, /contact1@example\.test|70000001|secret body|secret message|BB-SECRET/)
  assert.match(serialized, /not a Bar-produced support snapshot/)
  assert.match(serialized, /Missing CC08 contract/)
  assert.ok(pack.redacted_fields.includes('license_key'))
})

test('CC08 loadCompanyEvidencePack assembles one scoped redacted audited bundle', async () => {
  const fake = createFakeDb({ tables: defaultTables() })
  const auditCalls = []
  const pack = await loadCompanyEvidencePack(fake, L(1), {
    ...DEPS,
    loadStats: async () => ({ plan: 'Starter', rooms: 2, users: 1, bookings_30d: 2, open_support: 1, expenses_30d: 999 }),
    loadSupportPage: async (lodgeId) => {
      const rows = defaultTables().support_tickets.filter(t => t.lodge_id === lodgeId)
      return { rows, total: rows.length, open_count: rows.filter(t => t.status === 'open').length,
        status_counts: Object.fromEntries(rows.map(t => [t.status, 1])) }
    },
    loadActivity: async () => [{ action: 'company_archived', actor_email: 'admin@example.test', details: { secret: 'activity-secret' }, created_at: '2026-01-05T00:00:00.000Z' }],
    recordAudit: async (...args) => { auditCalls.push(args); return { recorded: true } },
    generatedBy: 'admin@example.test'
  })
  assert.equal(pack.kind, 'command-central-company-evidence-pack')
  assert.equal(pack.company.lodge_name, 'Alpha Lodge')
  assert.equal(pack.stats.rooms, 2)
  assert.equal(pack.stats.users, 1)
  assert.equal(pack.support.total, 2, 'only this lodge tickets, never the portfolio')
  assert.equal(pack.support.open, 1)
  assert.equal(pack.support.by_status.open, 1)
  assert.equal(pack.support.by_status.resolved, 1)
  assert.equal(pack.recent_activity[0].action, 'company_archived')
  const serialized = JSON.stringify(pack)
  assert.doesNotMatch(serialized, /contact1@example\.test|\+267-70000001|secret ticket body|activity-secret/)
  assert.equal(pack.audit.recorded, true)
  assert.equal(auditCalls.length, 1, 'export is audited through the injected recorder')
  assert.equal(auditCalls[0][2], 'company_evidence_pack_exported')
  assert.equal(auditCalls[0][3].entity_id, L(1))
  // The settings read behind the pack is lodge-scoped, not a portfolio pull.
  const settingsQueries = fake.queries.filter((q) => q.table === 'settings')
  assert.ok(settingsQueries.length >= 1)
  assert.ok(settingsQueries.every((q) => q.ops.some((op) => op.method === 'eq' && op.column === 'lodge_id' && op.value === L(1))))
  await assert.rejects(loadCompanyEvidencePack(fake, L(9), {
    ...DEPS,
    loadStats: async () => null,
    loadActivity: async () => [],
    recordAudit: async () => ({ recorded: true })
  }), /not found/i)
})

test('CC07/CC08 renderer and bridge wiring contracts', () => {
  const adminCentral = readFileSync(new URL('../src/renderer/src/components/AdminCentral.jsx', import.meta.url), 'utf8')
  const client360 = readFileSync(new URL('../src/renderer/src/components/Client360.jsx', import.meta.url), 'utf8')
  const preload = readFileSync(new URL('../src/preload/index.js', import.meta.url), 'utf8')
  const mainIndex = readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8')
  const domain = readFileSync(new URL('../src/main/domains/admin.js', import.meta.url), 'utf8')
  const core = readFileSync(new URL('../src/main/domains/companyDirectory.js', import.meta.url), 'utf8')

  // Drift guard: the selects injected by admin.js are the ones tested here.
  assert.match(domain, new RegExp(FULL_SELECT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(domain, /loadCompaniesPage\(requireAdmin\(\), params, companyDirectoryDeps\(\)\)/)
  assert.match(domain, /loadCompanyEvidencePack\(requireAdmin\(\), targetLodgeId/)
  assert.match(domain, /loadStats: \(lodgeId\) => getCompanyStats\(lodgeId\)/)
  assert.match(domain, /recordAudit:.*logAdminActivity/)
  assert.match(core, /count: 'exact'/)
  assert.match(core, /\.order\('lodge_id', \{ ascending: true \}\)/)
  assert.match(core, /company_evidence_pack_exported/)
  assert.match(mainIndex, /admin:getCompanies'[\s\S]{0,400}getCompaniesPage/)
  assert.match(mainIndex, /admin:getCompanyEvidencePack/)
  assert.match(mainIndex, /command_central\.companies\.manage/)
  assert.match(preload, /getCompanies: \(params\) => invoke\('admin:getCompanies', params\)/)
  assert.match(preload, /getCompanyEvidencePack: \(lodgeId\) => invoke\('admin:getCompanyEvidencePack', lodgeId\)/)

  assert.match(adminCentral, /companies-directory:/)
  assert.match(adminCentral, /window\.api\.admin\.getCompanies\(\{/)
  assert.match(adminCentral, /setDirectoryPage/)
  assert.match(adminCentral, /usingDirectoryPaging \? directoryPage : companyPage/)
  assert.match(client360, /getCompanyEvidencePack\?\.\(lodgeId\)/)
  assert.match(client360, /command-central-company-evidence-pack/)
  assert.match(client360, /not a Bar support snapshot/)
})
