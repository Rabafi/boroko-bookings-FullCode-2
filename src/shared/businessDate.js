// Trading dates use an explicit timezone and wall-clock cutoff. A repeated
// cutoff uses its first occurrence; a nonexistent cutoff is unavailable.
const DAY = 86400000
const formatters = new Map()
function formatter(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone) return null
  if (!formatters.has(timeZone)) {
    try {
      formatters.set(timeZone, new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit',
        day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }))
    } catch { return null }
  }
  return formatters.get(timeZone)
}

// The authority calculates its trading date from the saved timezone setting.
// Require the business record to agree before showing date-sensitive guidance.
export function configuredBusinessTimezone(bootstrap) {
  const timezone = bootstrap?.data?.settings?.timezone?.value
  return typeof timezone === 'string' && timezone.length > 0
    && bootstrap?.data?.business?.timezone === timezone && formatter(timezone) ? timezone : null
}
function wallParts(epoch, fmt) {
  const parts = Object.fromEntries(fmt.formatToParts(new Date(epoch)).map(({ type, value }) => [type, value]))
  return { date: `${parts.year}-${parts.month}-${parts.day}`,
    wall: Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`) }
}
function validDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const epoch = Date.parse(date + 'T00:00:00Z')
  return Number.isFinite(epoch) && new Date(epoch).toISOString().slice(0, 10) === date
}

/** Return the UTC instant of a trading day's cutoff, or null if unavailable. */
export function businessDayBoundary(date, profile = {}) {
  if (!profile || typeof profile !== 'object') return null
  const { timeZone } = profile
  const cutoff = profile.cutoff ?? profile.businessDayCutoff
  if (!validDate(date) || typeof cutoff !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(cutoff)) return null
  const fmt = formatter(timeZone)
  if (!fmt) return null
  const wall = Date.parse(`${date}T${cutoff}:00Z`)
  const offsets = new Set()
  // Sample either side of transitions to identify both offsets. Comparing
  // wall times verifies each candidate, including repeated local times.
  for (const delta of [-2 * DAY, -DAY, 0, DAY, 2 * DAY]) {
    const sample = wall + delta
    offsets.add(wallParts(sample, fmt).wall - sample)
  }
  const candidates = [...offsets].map((offset) => wall - offset)
    .filter((instant) => wallParts(instant, fmt).wall === wall)
  return candidates.length ? Math.min(...candidates) : null
}

/** Map an instant to the trading date; refuse ambiguous configuration. */
export function businessDateAt(instant, profile) {
  const epoch = instant instanceof Date ? instant.getTime() : typeof instant === 'number' ? instant
    : typeof instant === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/i.test(instant) ? Date.parse(instant) : NaN
  const fmt = formatter(profile?.timeZone)
  if (!Number.isFinite(epoch) || !fmt || Math.abs(epoch) > 8.64e15 - 3 * DAY) return null
  const date = wallParts(epoch, fmt).date
  const boundary = businessDayBoundary(date, profile)
  if (boundary === null) return null
  if (epoch >= boundary) return date
  const previous = new Date(Date.parse(date + 'T00:00:00Z') - DAY).toISOString().slice(0, 10)
  return businessDayBoundary(previous, profile) === null ? null : previous
}
