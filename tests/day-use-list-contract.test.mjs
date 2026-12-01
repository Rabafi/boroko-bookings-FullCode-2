/**
 * Day-use list/read contract.
 *
 * The front desk list, cache refresh, reports and Manager PWA all read the
 * same pool_day_use row. A narrow projection silently drops guest names,
 * activity names, payment and extras after a refresh. Keep every reader on
 * the same column contract, and keep custom activity names storage-safe.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DAY_USE_LEGACY_ACTIVITY_TYPES,
  normalizeDayUseActivityTypeForStorage,
  normalizeDayUseTemplate
} from '../src/shared/dayUseConfig.js'
import {
  getDayUseActivityLabel,
  normalizeDayUseReportRow
} from '../src/shared/dayUseReporting.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFileSync(resolve(ROOT, path), 'utf8')

/** Fields the front-desk list, reports and PWA render. */
const REQUIRED_DAY_USE_FIELDS = [
  'guest_name',
  'phone',
  'template_key',
  'template_name',
  'activity_type',
  'duration_hours',
  'payment_method',
  'extras',
  'resource_name',
  'status',
  'total',
  'deposit_amount',
  'balance_due'
]

/** @param {string} source @param {string} table */
function selectColumnsFor(source, table) {
  const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const matcher = new RegExp(`from\\('${escaped}'\\)\\s*\\.\\s*select\\(\\s*'([^']+)'\\s*\\)`, 'g')
  const columns = []
  for (const match of source.matchAll(matcher)) columns.push(match[1])
  return columns
}

const poolDomain = read('src/main/domains/pool.js')
const cacheRefresh = read('src/main/domains/cacheRefresh.js')
const reportsDomain = read('src/main/domains/reports.js')
const managerApi = read('manager-pwa/src/lib/api.js')

test('every day-use list reader selects the same full column contract', () => {
  const poolSelect = poolDomain.match(/const POOL_DAY_USE_LIST_SELECT = '([^']+)'/)?.[1]
  const cacheSelect = cacheRefresh.match(/const POOL_DAY_USE_SELECT = '([^']+)'/)?.[1]
  const pwaSelect = managerApi.match(/const DAY_USE_LIST_SELECT = '([^']+)'/)?.[1]
  const reportSelects = selectColumnsFor(reportsDomain, 'pool_day_use')
  // reports.js also has a deliberate `select('total')` revenue aggregate.
  // Only the full upcoming-day-use projection is part of the display contract.
  const reportFullSelect = reportSelects.find((columns) => columns.includes('guest_name'))

  assert.ok(poolSelect, 'pool.js day-use list select must exist')
  assert.ok(cacheSelect, 'cacheRefresh.js day-use select must exist')
  assert.ok(pwaSelect, 'Manager PWA day-use select must exist')
  assert.ok(reportFullSelect, 'reports.js upcoming day-use select must include guest_name')

  const readers = [
    ['src/main/domains/pool.js', poolSelect],
    ['src/main/domains/cacheRefresh.js', cacheSelect],
    ['manager-pwa/src/lib/api.js', pwaSelect],
    ['src/main/domains/reports.js upcoming day-use select', reportFullSelect]
  ]

  for (const [label, columns] of readers) {
    const selected = new Set(columns.split(',').map((column) => column.trim()))
    for (const field of REQUIRED_DAY_USE_FIELDS) {
      assert.ok(selected.has(field), `${label} must select ${field}`)
    }
  }

  // The pooled list/cache/report/PWA projections are one contract. If they
  // ever diverge, a refresh can quietly replace rich cached rows with thin
  // server rows again.
  assert.equal(cacheSelect, poolSelect, 'cache refresh and desktop list must select identical columns')
  assert.equal(pwaSelect, poolSelect, 'Manager PWA and desktop list must select identical columns')
  assert.equal(reportFullSelect, poolSelect, 'reports and desktop list must select identical columns')
})

test('invoice_number stays synthetic and is never selected as a database column', () => {
  // pool_day_use has no invoice_number column; the UI builds DAY-<id>.
  assert.doesNotMatch(poolDomain, /POOL_DAY_USE_LIST_SELECT = '[^']*invoice_number/)
  assert.doesNotMatch(cacheRefresh, /POOL_DAY_USE_SELECT = '[^']*invoice_number/)
  assert.doesNotMatch(managerApi, /DAY_USE_LIST_SELECT = '[^']*invoice_number/)
})

test('custom activity names stay flexible but write a legacy-safe activity_type', () => {
  assert.deepEqual(DAY_USE_LEGACY_ACTIVITY_TYPES, ['pool', 'facility', 'braai', 'mixed'])

  assert.equal(normalizeDayUseActivityTypeForStorage('braai'), 'braai')
  assert.equal(normalizeDayUseActivityTypeForStorage('rhino-tracking'), 'facility')
  assert.equal(normalizeDayUseActivityTypeForStorage('rhino-tracking', { includes_pool: true }), 'pool')
  assert.equal(normalizeDayUseActivityTypeForStorage('rhino-tracking', { includes_braai: true }), 'braai')
  assert.equal(normalizeDayUseActivityTypeForStorage('rhino-tracking', { includes_pool: true, includes_braai: true }), 'mixed')
  assert.equal(normalizeDayUseActivityTypeForStorage('', {}), 'facility')

  for (const value of ['', 'game-drive', 'Rhino Tracking', 'braai']) {
    const stored = normalizeDayUseActivityTypeForStorage(value, { includes_braai: true })
    assert.ok(DAY_USE_LEGACY_ACTIVITY_TYPES.includes(stored), `${value || '(empty)'} must map to a database-safe type`)
  }
})

test('a user-named activity keeps its custom name in the list and reports', () => {
  const template = normalizeDayUseTemplate({
    name: 'Rhino Tracking',
    description: 'Track rhino on foot with a guide',
    activity_type: 'rhino-tracking',
    includes_pool: false,
    includes_facility_access: false,
    includes_braai: false,
    pricing_mode: 'per_person',
    fee_per_adult: 450
  })

  assert.equal(template.name, 'Rhino Tracking')
  assert.equal(template.activity_type, 'facility')
  assert.equal(getDayUseActivityLabel(template), 'Rhino Tracking')

  const row = normalizeDayUseReportRow({
    guest_name: 'School Group A',
    template_name: 'Rhino Tracking',
    activity_type: 'facility',
    adults: 2,
    children: 0,
    total: 900
  })
  assert.equal(row.guest, 'School Group A')
  assert.equal(row.templateName, 'Rhino Tracking')
  assert.equal(row.activityLabel, 'Rhino Tracking')
  assert.equal(row.total, 900)
})
