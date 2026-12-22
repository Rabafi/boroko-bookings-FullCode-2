// Recovery times are entered on the device. Reject nonexistent and repeated
// wall times instead of letting Date silently shift or choose an occurrence.
const DAY = 86400000

export function recoveryDeviceTimezone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null } catch { return null }
}

export function resolveRecoveryLocalTime(value, timeZone) {
  const fail = error => ({ ok: false, error })
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    return fail('Choose an explicit local date and time for recovery.')
  }
  const wall = Date.parse(`${value}:00Z`)
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 16) !== value) {
    return fail('Choose a valid local date and time for recovery.')
  }
  if (!timeZone) return fail('The device time zone could not be confirmed. Check the computer clock settings.')
  let formatter
  try {
    formatter = new Intl.DateTimeFormat('en-CA-u-ca-iso8601-nu-latn', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
      minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    })
  } catch { return fail('The device time zone could not be confirmed. Check the computer clock settings.') }
  const localWall = instant => {
    const p = Object.fromEntries(formatter.formatToParts(new Date(instant)).map(({ type, value: part }) => [type, part]))
    return Date.parse(`${p.year.padStart(4, '0')}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`)
  }
  const offsets = new Set([-2, -1, 0, 1, 2].map(day => {
    const sample = wall + day * DAY
    return localWall(sample) - sample
  }))
  const candidates = [...offsets].map(offset => wall - offset).filter(instant => localWall(instant) === wall)
  if (!candidates.length) return fail('This local time does not exist in the device time zone. Choose a valid time.')
  if (candidates.length !== 1) return fail('This local time occurs twice in the device time zone. Choose an unambiguous time before continuing.')
  return { ok: true, iso: new Date(candidates[0]).toISOString() }
}
