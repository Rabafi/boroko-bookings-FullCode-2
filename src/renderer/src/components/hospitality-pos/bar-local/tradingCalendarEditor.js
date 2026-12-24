import { verifiedBriefingAuthority } from './publishedBriefing.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const COMMAND = 'settings.trading_calendar.set'
export const CALENDAR_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

function minute(text) {
  const match = /^(\d{2}):(\d{2})$/.exec(text)
  if (!match || +match[1] > 23 || +match[2] > 59) throw new Error('Use 24-hour times such as 09:00.')
  return +match[1] * 60 + +match[2]
}
function clock(value) {
  const n = ((value % 1440) + 1440) % 1440
  return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0')
}
export function formatCalendarIntervals(intervals, boundary) {
  return (intervals || []).map(({ start, end }) => clock(boundary + start) + '-' + clock(boundary + end)).join(', ')
}
export function parseCalendarIntervals(text, boundary) {
  if (!Number.isInteger(boundary) || boundary < 0 || boundary > 1439) throw new Error('Choose a valid service-day boundary.')
  if (!text.trim()) return []
  const ranges = text.split(',').map(part => {
    const pair = part.trim().split('-')
    if (pair.length !== 2) throw new Error('Enter hours as 09:00-17:00, separated by commas.')
    const start = (minute(pair[0].trim()) - boundary + 1440) % 1440
    const end = (minute(pair[1].trim()) - boundary + 1440) % 1440 || 1440
    return { start, end }
  })
  let previous = 0
  if (ranges.length > 4) throw new Error('Use at most four intervals per day.')
  for (const range of ranges) {
    if (range.start < previous || range.end <= range.start) throw new Error('Hours must be ordered and must not overlap or cross the service-day boundary.')
    previous = range.end
  }
  return ranges
}
export function calendarSpecFromEditor(editor, version) {
  const boundary = minute(editor.boundary)
  const realDate = value => /^20\d\d-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
    && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value
  if (!realDate(editor.effective) || !editor.reason.trim() || !Number.isSafeInteger(version) || version < 0
    || !/^(UTC|[A-Za-z_]+\/[A-Za-z0-9_+/-]+)$/.test(editor.zone) || /^(posix|right)\//.test(editor.zone)) {
    throw new Error('Enter an effective date, IANA time zone and reason.')
  }
  try { new Intl.DateTimeFormat('en', { timeZone: editor.zone }).format(0) }
  catch { throw new Error('Choose a recognized IANA time zone.') }
  const seen = new Set()
  const exceptions = editor.exceptions.map(row => {
    if (!realDate(row.date) || row.date < editor.effective || seen.has(row.date)
      || Date.parse(row.date) - Date.parse(editor.effective) > 730 * 86400000) {
      throw new Error('Exception dates must be unique and within 730 days of the effective date.')
    }
    seen.add(row.date)
    return { date: row.date, intervals: parseCalendarIntervals(row.hours, boundary) }
  })
  if (exceptions.length > 64 || editor.weekly.length !== 7 || editor.reason.trim().length > 500) throw new Error('Check the calendar limits.')
  return { expected_version: version, effective_from: editor.effective, time_zone: editor.zone, boundary_minute: boundary,
    weekly: editor.weekly.map(hours => parseCalendarIntervals(hours, boundary)), exceptions, reason: editor.reason.trim() }
}

// Save the exact reviewed request before sending. An uncertain response must
// reuse the same operation ID, including after a renderer restart.
export function createCalendarPublisher(bridge, scope, storage) {
  if (!bridge?.command || !bridge?.getStatus || !bridge?.getOpenIntents || !bridge?.retryOperation || !storage
    || ![scope?.businessId, scope?.outletId, scope?.staffId].every(v => UUID.test(v || ''))) {
    throw new Error('A verified local Bar owner session is required.')
  }
  const key = 'bar-local:trading-calendar:' + [scope.businessId, scope.outletId, scope.staffId].join(':')
  function pending() {
    const raw = storage.getItem(key)
    if (!raw) return null
    const saved = JSON.parse(raw)
    if (saved.command !== COMMAND || !UUID.test(saved.operation_id || '') || !UUID.test(saved.authority_id || '')
      || !Number.isSafeInteger(saved.authority_epoch) || saved.authority_epoch < 1 || !saved.payload
      || !Number.isSafeInteger(saved.payload.expected_version) || !Array.isArray(saved.payload.weekly)
      || saved.payload.weekly.length !== 7 || !Array.isArray(saved.payload.exceptions)) {
      throw new Error('The saved calendar request is unreadable. Contact support.')
    }
    return saved
  }
  async function currentAuthority() {
    const status = await bridge.getStatus()
    const authority = verifiedBriefingAuthority(status, {
      business_id: scope.businessId, outlet_id: scope.outletId, actor_staff_id: scope.staffId
    })
    if (!authority || (status.session.staff.role !== 'owner')) throw new Error('The local owner session changed. Refresh before retrying.')
    return authority
  }
  async function send(saved) {
    const authority = await currentAuthority()
    if (saved.authority_id !== authority.authority_id || saved.authority_epoch !== authority.authority_epoch) {
      throw new Error('The saved calendar request belongs to a different authority. Contact support.')
    }
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('The local operation journal is unavailable.')
    const same = open.find(item => item.operation_id === saved.operation_id)
    if (same && (same.command !== COMMAND || same.scope?.business_id !== scope.businessId
      || same.scope?.outlet_id !== scope.outletId || same.scope?.actor_staff_id !== scope.staffId
      || same.scope?.authority_id !== authority.authority_id || same.scope?.authority_epoch !== authority.authority_epoch)) {
      throw new Error('The saved operation belongs to another session. Contact support.')
    }
    if (!same && open.length) throw new Error('Resolve the other local operation before saving.')
    const reply = same ? await bridge.retryOperation(saved.operation_id)
      : await bridge.command({ command: saved.command, operation_id: saved.operation_id, payload: saved.payload })
    if (!['committed_local', 'refused'].includes(reply?.outcome)) throw new Error('The outcome is uncertain. Retry the saved calendar request.')
    storage.removeItem(key)
    if (reply.outcome === 'refused') throw new Error(reply.error?.message || 'The calendar change was refused. Refresh and review it.')
    return reply
  }
  return { pending, async save(payload) {
    if (pending()) throw new Error('Resolve the saved calendar request first.')
    const authority = await currentAuthority()
    const saved = { command: COMMAND, operation_id: globalThis.crypto.randomUUID(), payload,
      authority_id: authority.authority_id, authority_epoch: authority.authority_epoch }
    storage.setItem(key, JSON.stringify(saved))
    return send(saved)
  }, async retry() {
    const saved = pending()
    if (!saved) throw new Error('No saved calendar request exists.')
    return send(saved)
  } }
}
