import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DAY_USE_LEGACY_ACTIVITY_TYPES,
  describeDayUseOperatingDays,
  effectiveDayUseSessionLimit,
  evaluateDayUseRules,
  evaluateDayUseSlotRules,
  findDayUseActivityByName,
  findDayUseResourceConflict,
  normalizeDayUseActivityTypeForStorage,
  normalizeDayUseStartTime,
  normalizeDayUseTemplate,
  normalizeOperatingDays,
  normalizeUsualStartTimes,
  resolveDayUseConfigSaveResult,
  validateDayUseActivityDraft
} from '../src/shared/dayUseConfig.js'
import { getDayUseAccessSummary, getDayUseActivityLabel } from '../src/shared/dayUseReporting.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dayUseSource = readFileSync(resolve(ROOT, 'src/renderer/src/components/DayUse.jsx'), 'utf8')

test('save result unwrap: {data, meta}', () => {
  const result = resolveDayUseConfigSaveResult({ data: { templates: [{ name: 'Game Drive' }], resources: [] }, meta: { persistence: 'remote' } })
  assert.equal(result.persistence, 'remote')
  assert.equal(result.config.templates[0].name, 'Game Drive')
})

test('save result unwrap: bare config', () => {
  const result = resolveDayUseConfigSaveResult({ templates: [{ name: 'Game Drive' }], resources: [] })
  assert.equal(result.persistence, 'device_only')
  assert.equal(result.config.templates[0].name, 'Game Drive')
})

test('duplicate name detection case/whitespace', () => {
  const templates = [{ key: 'game-drive', name: 'Game Drive' }]
  assert.ok(findDayUseActivityByName(templates, '  game drive  '))
  assert.equal(findDayUseActivityByName(templates, 'Other'), null)
  assert.equal(findDayUseActivityByName(templates, 'Game Drive', { excludeKey: 'game-drive' }), null)
})

test('resource conflict lookup returns the original matching row', () => {
  const existing = {
    id: 'entry-1',
    date: '2026-11-14',
    status: 'reserved',
    resource_key: 'pool-lounger',
    start_time: '10:00',
    duration_hours: 2
  }
  const conflict = findDayUseResourceConflict([existing], {
    date: '2026-11-14',
    resource_key: 'pool-lounger',
    start_time: '11:00',
    duration_hours: 1
  })
  assert.strictEqual(conflict, existing)
})

test('archive flag survives normalization', () => {
  const templates = [
    normalizeDayUseTemplate({ name: 'Game Drive', archived: false }),
    normalizeDayUseTemplate({ name: 'Old Activity', archived: true })
  ]
  const active = templates.filter((t) => t.archived !== true)
  assert.equal(active.length, 1)
  assert.equal(active[0].name, 'Game Drive')
})

test('defaults: all includes false', () => {
  const t = normalizeDayUseTemplate({ name: 'Game Drive' })
  assert.equal(t.includes_pool, false)
  assert.equal(t.includes_facility_access, false)
  assert.equal(t.includes_braai, false)
})

test('rule evaluation: closed day', () => {
  const template = { name: 'Game Drive', operating_days: [1, 2, 3, 4, 5, 6] } // closed Sunday (0)
  const r = evaluateDayUseRules(template, { date: '2026-11-15', adults: 2, children: 0 }) // Sunday
  assert.ok(r.errors.some((e) => /closed on Sunday/i.test(e)))
})

test('rule evaluation: outside season', () => {
  const template = { name: 'Game Drive', season_start: '2026-06-01', season_end: '2026-08-31' }
  const r = evaluateDayUseRules(template, { date: '2026-09-15', adults: 2, children: 0 })
  assert.ok(r.errors.some((e) => /ended on/i.test(e)))
})

test('legacy session limits preserve the effective value on edit and save', () => {
  const fixtures = [
    [{ capacity_per_slot: 8, max_participants: 5 }, 5],
    [{ capacity_per_slot: 7, max_participants: 0 }, 7],
    [{ capacity_per_slot: 0, max_participants: 6 }, 6],
    [{ capacity_per_slot: 0, max_participants: 0 }, 0]
  ]
  for (const [legacy, expected] of fixtures) {
    const edit = normalizeDayUseTemplate({ name: 'Activity', ...legacy })
    assert.equal(effectiveDayUseSessionLimit(edit), expected)
    assert.equal(edit.capacity_per_slot, expected)
    assert.equal(edit.max_participants, expected)
    const saved = normalizeDayUseTemplate(edit)
    assert.equal(effectiveDayUseSessionLimit(saved), expected)
  }
})

test('maximum people is aggregate per session, not a per-booking party cap', () => {
  const template = { name: 'Activity', capacity_per_slot: 4, max_participants: 4 }
  assert.deepEqual(evaluateDayUseRules(template, { date: '2026-11-10', adults: 5, children: 0 }).errors, [])
  const slot = evaluateDayUseSlotRules(template, { date: '2026-11-10', adults: 5, children: 0 }, { bookedGuests: 0 })
  assert.ok(slot.errors.some((e) => /time slot allows up to 4 people/i.test(e)))
})

test('rule evaluation: below minimum warning', () => {
  const template = { name: 'Game Drive', min_participants: 4 }
  const r = evaluateDayUseRules(template, { date: '2026-11-10', adults: 2, children: 0 })
  assert.ok(r.warnings.some((w) => /at least 4 people are needed/i.test(w)))
})

test('rule evaluation: min_age advisory', () => {
  const template = { name: 'Game Drive', min_age: 12 }
  const r = evaluateDayUseRules(template, { date: '2026-11-10', adults: 2, children: 1 })
  assert.ok(r.warnings.some((w) => /12\+/i.test(w)))
})

test('normalization round-trips new rule fields', () => {
  const t = normalizeDayUseTemplate({
    name: 'Game Drive',
    min_participants: 4,
    max_participants: 10,
    min_age: 12,
    operating_days: [1, 2, 3],
    season_start: '2026-05-01',
    season_end: '2026-09-30',
    usual_start_times: ['07:30', '10:30'],
    archived: true
  })
  assert.equal(t.min_participants, 4)
  assert.equal(t.max_participants, 10)
  assert.equal(t.min_age, 12)
  assert.deepEqual(t.operating_days, [1, 2, 3])
  assert.equal(t.season_start, '2026-05-01')
  assert.equal(t.season_end, '2026-09-30')
  assert.deepEqual(t.usual_start_times, ['07:30', '10:30'])
  assert.equal(t.archived, true)
})

test('activity validation checks minimum people against the effective session limit', () => {
  const invalid = validateDayUseActivityDraft({ name: 'Activity', min_participants: 6, capacity_per_slot: 8, max_participants: 5 })
  assert.ok(invalid.errors.some((e) => /minimum people cannot be more than the maximum people per session/i.test(e)))
  const valid = validateDayUseActivityDraft({ name: 'Activity', min_participants: 5, capacity_per_slot: 8, max_participants: 5 })
  assert.equal(valid.errors.some((e) => /minimum people/i.test(e)), false)
})

test('Activity Setup exposes one labeled aggregate session limit control', () => {
  assert.match(dayUseSource, /Maximum people per session/)
  assert.match(dayUseSource, /Total adults and children across all bookings for this activity at the same date and start time/)
  assert.doesNotMatch(dayUseSource, /Maximum guests per time slot/)
})

test('normalizeOperatingDays defaults all days', () => {
  assert.deepEqual(normalizeOperatingDays(undefined), [0, 1, 2, 3, 4, 5, 6])
})

test('normalizeUsualStartTimes filters invalid', () => {
  assert.deepEqual(normalizeUsualStartTimes(['07:30', 'bad', '10:30']), ['07:30', '10:30'])
})

test('access summary: no false Facility', () => {
  const t = normalizeDayUseTemplate({ name: 'Game Drive', includes_pool: false, includes_facility_access: false, includes_braai: false })
  const summary = getDayUseAccessSummary(t)
  assert.notEqual(summary, 'Facility')
  assert.notEqual(summary, 'Pool')
})

test('missing includes never default the label to Pool access', () => {
  assert.equal(getDayUseActivityLabel({ includes_pool: false }), 'Day use')
  assert.equal(getDayUseActivityLabel({ activity_type: 'pool', includes_pool: false }), 'Day use')
  assert.equal(getDayUseActivityLabel({ includes_pool: true }), 'Pool access')
  assert.equal(getDayUseActivityLabel({ includes_braai: true }), 'Braai / barbecue')
  // Rows written before the include flags existed keep their legacy label.
  assert.equal(getDayUseActivityLabel({ activity_type: 'facility' }), 'Facility Access')
})

test('explicit all-false includes override a stale legacy activity_type', () => {
  const stored = normalizeDayUseActivityTypeForStorage('pool', {
    includes_pool: false,
    includes_facility_access: false,
    includes_braai: false
  })
  assert.equal(stored, 'facility')
  assert.ok(DAY_USE_LEGACY_ACTIVITY_TYPES.includes(stored))
  // Legacy values still survive when the caller does not supply all flags.
  assert.equal(normalizeDayUseActivityTypeForStorage('braai'), 'braai')
})

test('rule evaluation: an empty open-day list means closed, not open all week', () => {
  const r = evaluateDayUseRules({ name: 'Game Drive', operating_days: [] }, { date: '2026-11-10', adults: 2, children: 0 })
  assert.ok(r.errors.some((e) => /no open days/i.test(e)))
})

test('rule evaluation: missing operating_days keeps older activities unrestricted', () => {
  const r = evaluateDayUseRules({ name: 'Game Drive' }, { date: '2026-11-10', adults: 2, children: 0 })
  assert.deepEqual(r.errors, [])
})

test('usual start times pad single-digit hours instead of dropping them', () => {
  assert.equal(normalizeDayUseStartTime('7:30'), '07:30')
  assert.equal(normalizeDayUseStartTime('16:00'), '16:00')
  assert.equal(normalizeDayUseStartTime('25:00'), '')
  assert.deepEqual(normalizeUsualStartTimes(['7:30', '10:30', 'bad']), ['07:30', '10:30'])
})

test('activity draft validation catches duplicate, limits, season and open days', () => {
  const templates = [normalizeDayUseTemplate({ name: 'Game Drive' })]
  const valid = {
    name: 'Rhino Tracking',
    min_participants: '2',
    capacity_per_slot: '8',
    max_participants: '8',
    min_age: '12',
    season_start: '2026-05-01',
    season_end: '2026-09-30',
    operating_days: [1, 2, 3, 4, 5],
    usual_start_times: ['07:30']
  }
  assert.deepEqual(validateDayUseActivityDraft(valid, { templates }).errors, [])

  assert.ok(validateDayUseActivityDraft({ ...valid, name: '  game drive ' }, { templates }).errors.some((e) => /already exists/i.test(e)))
  assert.ok(validateDayUseActivityDraft({ ...valid, name: 'x'.repeat(61) }, { templates }).errors.some((e) => /60 characters/i.test(e)))
  assert.ok(validateDayUseActivityDraft({ ...valid, min_participants: '9' }, { templates }).errors.some((e) => /minimum people/i.test(e)))
  assert.ok(validateDayUseActivityDraft({ ...valid, season_start: '2026-10-01', season_end: '2026-09-30' }, { templates }).errors.some((e) => /on or before/i.test(e)))
  assert.ok(validateDayUseActivityDraft({ ...valid, operating_days: [] }, { templates }).errors.some((e) => /at least one day/i.test(e)))
  assert.ok(validateDayUseActivityDraft({ ...valid, usual_start_times: ['7:30', 'later'] }, { templates }).errors.some((e) => /not a valid start time/i.test(e)))

  // Editing the same activity must not collide with itself.
  assert.deepEqual(validateDayUseActivityDraft(valid, { templates: [normalizeDayUseTemplate({ ...valid })], excludeKey: 'rhino-tracking' }).errors, [])
})

test('open-day summary never renders an empty weekday list', () => {
  assert.equal(describeDayUseOperatingDays([0, 1, 2, 3, 4, 5, 6]), 'Mon-Sun')
  assert.equal(describeDayUseOperatingDays([1, 3, 5]), 'Mon, Wed, Fri')
  assert.equal(describeDayUseOperatingDays([]), 'Closed')
  assert.equal(describeDayUseOperatingDays(undefined), 'Mon-Sun')
})

test('Day Use screen imports every shared helper it calls', () => {
  const callNames = ['evaluateDayUseRules', 'findDayUseActivityByName', 'validateDayUseActivityDraft', 'describeDayUseOperatingDays']
  for (const name of callNames) {
    assert.match(dayUseSource, new RegExp(`\\b${name}\\b`), `${name} must be used`)
    assert.match(dayUseSource, new RegExp(`^\\s*${name},?$`, 'm'), `${name} must be imported`)
  }
})

test('activity setup saves are never optimistically written to the list', () => {
  assert.doesNotMatch(dayUseSource, /setConfigTemplates\(next/, 'setup must persist before mutating the visible list')
  assert.doesNotMatch(dayUseSource, /setConfigResources\(next/, 'resource setup must persist before mutating the visible list')
})

test('editing a saved activity seeds usable bundle row ids', () => {
  assert.match(
    dayUseSource,
    /bundled_extras: Array\.isArray\(seed\.bundled_extras\) \? seed\.bundled_extras\.map\(\(extra\) => createExtraDraft\(extra\)\) : \[\]/,
    'emptyTemplateDraft must give each bundled extra its own row id'
  )
})

test('a one-off activity name never inherits chargeable bundled extras', () => {
  const start = dayUseSource.indexOf('function clearActivitySelection')
  assert.ok(start >= 0, 'clearActivitySelection must exist')
  const body = dayUseSource.slice(start, dayUseSource.indexOf('\n}', start))
  assert.match(body, /activity_rules: null/, 'one-off must clear inherited booking rules')
  assert.match(body, /extras: \[\]/, 'one-off must clear inherited chargeable extras')
  assert.match(
    dayUseSource,
    /next\.extras = \(normalized\.bundled_extras \|\| \[\]\)\.map\(\(extra\) => createExtraDraft\(extra\)\)/,
    'typing a saved activity name must seed those extras directly from the shared normalizer'
  )
  // The typed name itself must survive a non-matching entry.
  assert.match(dayUseSource, /template_name: prev\.template_name \|\| ''/, 'a one-off name must keep the operator\'s text')
})
