// RS08 pure drill-target policy: explicit-instant validation and honest
// suggestion from verified base/archive evidence. No I/O here — callers read
// the manifest/status, this module only judges plain values so the rules are
// unit-testable without a database or a drill run. Erasable types only.

export type DrillTargetValidation =
  | { ok: true; targetMs: number }
  | { ok: false; reason: string }

export type DrillSuggestionInput = {
  packages: ReadonlyArray<{
    id: string
    created_at: string
    authenticated: boolean
    database_matches_current: boolean
  }>
  archive: {
    enabled: boolean
    available?: boolean
    last_archived_time?: unknown
    last_failed_time?: unknown
    failed_count?: unknown
  } | null
}

export type DrillSuggestion = {
  base_id: string
  target_time: string
  base_created_at: string
  basis: string
}

const ISO_INSTANT = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d{1,6}))?(Z|([+-])(\d\d):(\d\d))$/

/** Parse an explicit instant without losing PostgreSQL's microsecond precision. */
function instantMicros(value: unknown): bigint | null {
  if (typeof value !== 'string') return null
  const match = ISO_INSTANT.exec(value)
  if (!match) return null
  const [, y, mo, d, h, mi, s, fraction = '', zone, sign, oh = '0', om = '0'] = match
  const [year, month, day, hour, minute, second, offsetHour, offsetMinute] =
    [y, mo, d, h, mi, s, oh, om].map(Number)
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23
    || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59) return null
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  date.setUTCHours(hour, minute, second, 0)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  const offset = zone === 'Z' ? 0 : (sign === '+' ? 1 : -1) * (offsetHour * 60 + offsetMinute)
  return BigInt(date.getTime() - offset * 60000) * 1000n + BigInt(fraction.padEnd(6, '0'))
}

/**
 * A drill target is dispatchable only as one explicit instant (ISO with an
 * offset) that is not in the future and not earlier than the chosen base.
 * A target exactly at the base instant needs no WAL replay and is allowed.
 */
export function validateDrillTarget(targetTime: unknown, baseCreatedAt: string | null, nowMs: number): DrillTargetValidation {
  if (typeof targetTime !== 'string' || !ISO_INSTANT.test(targetTime)) {
    return { ok: false, reason: 'Choose a recovery time with its date, time and timezone offset (for example 2026-12-13T21:30:00+02:00). Nothing was started.' }
  }
  const targetMicros = instantMicros(targetTime)
  if (targetMicros === null || !Number.isFinite(nowMs)) {
    return { ok: false, reason: 'That recovery time is not a real date and time. Choose another time. Nothing was started.' }
  }
  if (targetMicros > BigInt(Math.trunc(nowMs)) * 1000n) {
    return { ok: false, reason: 'That recovery time is in the future. Choose a time that has already passed. Nothing was started.' }
  }
  if (baseCreatedAt !== null) {
    const baseMicros = instantMicros(baseCreatedAt)
    if (baseMicros === null) return { ok: false, reason: 'The recovery base time could not be verified. Choose an authenticated base. Nothing was started.' }
    if (targetMicros < baseMicros) {
      return { ok: false, reason: 'That time is earlier than the chosen recovery base. Choose the base time or later, or choose an older base. Nothing was started.' }
    }
  }
  return { ok: true, targetMs: Number(targetMicros / 1000n) }
}

/**
 * Suggest the newest eligible base (authenticated, this database) and a
 * target inside the last archived WAL time when archiving is healthy, else
 * the base instant itself. The suggestion is only a starting point: the
 * drill remains the proof, and a coverage gap still fails safely.
 */
export function suggestDrillTarget(input: DrillSuggestionInput, nowMs: number): DrillSuggestion | null {
  const eligible = (input.packages ?? [])
    .filter((item) => item.authenticated === true && item.database_matches_current === true
      && typeof item.id === 'string' && item.id.length > 0)
    .map((item) => ({ item, createdMicros: instantMicros(item.created_at) }))
    .filter((entry): entry is typeof entry & { createdMicros: bigint } => entry.createdMicros !== null
      && Number.isFinite(nowMs) && entry.createdMicros <= BigInt(Math.trunc(nowMs)) * 1000n)
    .sort((a, b) => a.createdMicros < b.createdMicros ? 1 : a.createdMicros > b.createdMicros ? -1 : 0)
  const newest = eligible[0]
  if (!newest) return null
  const archive = input.archive
  const archivedMicros = archive ? instantMicros(archive.last_archived_time) : null
  const failedCount = archive ? Number(archive.failed_count) : NaN
  const lastFailedMicros = archive ? instantMicros(archive.last_failed_time) : null
  const walHealthy = archive?.enabled === true && archive.available !== false
    && archivedMicros !== null && archivedMicros >= newest.createdMicros
    && !(Number.isFinite(failedCount) && failedCount > 0)
    && !(lastFailedMicros !== null && lastFailedMicros > newest.createdMicros)
  if (walHealthy) {
    return {
      base_id: newest.item.id,
      target_time: archivedMicros! <= BigInt(Math.trunc(nowMs)) * 1000n
        ? String(archive!.last_archived_time) : new Date(nowMs).toISOString(),
      base_created_at: newest.item.created_at,
      basis: 'Newest authenticated base on this database; target at the last archived WAL time. A gap in the archive still fails the drill safely — the drill is the proof.',
    }
  }
  return {
    base_id: newest.item.id,
    target_time: newest.item.created_at,
    base_created_at: newest.item.created_at,
    basis: 'Newest authenticated base on this database; target is the base instant itself, which needs no WAL replay.',
  }
}
