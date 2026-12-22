/** Validate calendar dates before passing owner report filters to PostgreSQL. */
export function isOwnerReportDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** Both endpoints use inclusive calendar days, independent of local DST. */
export function ownerReportPeriodError(from: unknown, to: unknown): 'invalid' | 'too_long' | null {
  if (!isOwnerReportDate(from) || !isOwnerReportDate(to) || from > to) return 'invalid'
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000 + 1
  return days > 93 ? 'too_long' : null
}
