import { array, dateString, fail, integer, keys, object, string, uuid } from './validation.js'
import type { Payload } from './validation.js'

function calendarDate(value: unknown, field: string): string {
  const date = dateString(value, field)
  if (!/^20\d\d-/.test(date)) fail(field, 'must be between 2000 and 2099')
  return date
}

function intervals(value: unknown, field: string) {
  let previousEnd = 0
  return array(value, field, { min: 0, max: 4 }).map((entry, index) => {
    const name = `${field}[${index}]`
    const row = object(entry, name)
    keys(row, name, ['start', 'end'])
    const start = integer(row.start, name + '.start', { min: previousEnd, max: 1439 })
    const end = integer(row.end, name + '.end', { min: start + 1, max: 1440 })
    previousEnd = end
    return { start, end }
  })
}

export function validateTradingCalendar(payload: Payload) {
  const body = object(payload, 'payload')
  keys(body, 'payload', ['expected_version', 'effective_from', 'time_zone', 'boundary_minute', 'weekly', 'exceptions', 'reason'])
  const effective = calendarDate(body.effective_from, 'effective_from')
  const zone = string(body.time_zone, 'time_zone', { min: 1, max: 100 })
  if (!(zone === 'UTC' || /^[A-Za-z_]+\/[A-Za-z0-9_+/-]+$/.test(zone)) || /^(posix|right)\//.test(zone)) {
    fail('time_zone', 'must be an IANA time zone')
  }
  const weekly = array(body.weekly, 'weekly', { min: 7, max: 7 }).map((day, index) => intervals(day, `weekly[${index}]`))
  const seen = new Set<string>()
  const first = Date.parse(effective + 'T00:00:00Z')
  const exceptions = array(body.exceptions, 'exceptions', { min: 0, max: 64 }).map((entry, index) => {
    const name = `exceptions[${index}]`
    const row = object(entry, name)
    keys(row, name, ['date', 'intervals'])
    const date = calendarDate(row.date, name + '.date')
    if (seen.has(date) || date < effective || Date.parse(date + 'T00:00:00Z') > first + 730 * 86400000) {
      fail(name + '.date', 'must be unique and within 730 days of the effective date')
    }
    seen.add(date)
    return { date, intervals: intervals(row.intervals, name + '.intervals') }
  })
  if (new TextEncoder().encode(JSON.stringify(body)).length > 16384) fail('payload', 'is too large')
  return {
    expected_version: integer(body.expected_version, 'expected_version', { min: 0, max: 999999999 }),
    effective_from: effective, time_zone: zone,
    boundary_minute: integer(body.boundary_minute, 'boundary_minute', { min: 0, max: 1439 }),
    weekly, exceptions, reason: string(body.reason, 'reason', { min: 1, max: 500, trim: true })
  }
}

export function validateTradingCalendarQuery(payload: Payload, day: boolean): Payload {
  const filters = object(payload, 'filters')
  keys(filters, 'filters', day ? ['outlet_id', 'business_date'] : ['outlet_id'])
  return {
    ...(filters.outlet_id === undefined ? {} : { outlet_id: uuid(filters.outlet_id, 'outlet_id') }),
    ...(day ? { business_date: calendarDate(filters.business_date, 'business_date') } : {})
  }
}
