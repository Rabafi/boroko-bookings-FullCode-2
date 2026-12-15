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

const ISO_INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/

function parseMs(value: unknown): number {
  if (typeof value !== 'string') return NaN
  return Date.parse(value)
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
  const targetMs = Date.parse(targetTime)
  if (!Number.isFinite(targetMs)) {
    return { ok: false, reason: 'That recovery time is not a real date and time. Choose another time. Nothing was started.' }
  }
  if (targetMs > nowMs) {
    return { ok: false, reason: 'That recovery time is in the future. Choose a time that has already passed. Nothing was started.' }
  }
  if (baseCreatedAt !== null) {
    const baseMs = Date.parse(baseCreatedAt)
    if (Number.isFinite(baseMs) && targetMs < baseMs) {
      return { ok: false, reason: 'That time is earlier than the chosen recovery base. Choose the base time or later, or choose an older base. Nothing was started.' }
    }
  }
  return { ok: true, targetMs }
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
    .map((item) => ({ item, createdMs: parseMs(item.created_at) }))
    .filter(({ createdMs }) => Number.isFinite(createdMs) && createdMs <= nowMs)
    .sort((a, b) => b.createdMs - a.createdMs)
  const newest = eligible[0]
  if (!newest) return null
  const archive = input.archive
  const archivedMs = archive ? parseMs(archive.last_archived_time) : NaN
  const failedCount = archive ? Number(archive.failed_count) : NaN
  const lastFailedMs = archive ? parseMs(archive.last_failed_time) : NaN
  const walHealthy = archive?.enabled === true && archive.available !== false
    && Number.isFinite(archivedMs) && archivedMs >= newest.createdMs
    && !(Number.isFinite(failedCount) && failedCount > 0)
    && !(Number.isFinite(lastFailedMs) && lastFailedMs > newest.createdMs)
  if (walHealthy) {
    return {
      base_id: newest.item.id,
      target_time: new Date(Math.min(archivedMs, nowMs)).toISOString(),
      base_created_at: newest.item.created_at,
      basis: 'Newest authenticated base on this database; target at the last archived WAL time. A gap in the archive still fails the drill safely — the drill is the proof.',
    }
  }
  return {
    base_id: newest.item.id,
    target_time: new Date(newest.createdMs).toISOString(),
    base_created_at: newest.item.created_at,
    basis: 'Newest authenticated base on this database; target is the base instant itself, which needs no WAL replay.',
  }
}
