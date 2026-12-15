import { createHash } from 'node:crypto'

/**
 * Pure eligibility logic for the daily physical recovery-base schedule
 * (RS05). Kept free of runtime service imports so the decision can be
 * unit-tested directly; `recoveryJobs.ts` owns the timer and job store.
 */

export interface SchedulePackageLike {
  authenticated: boolean
  database_matches_current?: boolean
  system_identifier?: string | null
  postgres_major?: string | null
  created_at: string
}

const SYSTEM_IDENTIFIER = /^\d{1,30}$/
export const DAILY_BASE_INTERVAL_MS = 86_400_000

export function recoveryIdentityReady(systemIdentifier: unknown, postgresMajor: unknown): boolean {
  return typeof systemIdentifier === 'string' && SYSTEM_IDENTIFIER.test(systemIdentifier)
    && typeof postgresMajor === 'string' && postgresMajor.length > 0
}

/**
 * Newest authenticated base belonging to THIS database/cluster/major.
 * A fresh base from another database or cluster never counts as this
 * Bar's daily base, and an unknown current identity matches nothing.
 */
export function latestEligibleBase(
  packages: readonly SchedulePackageLike[],
  currentSystemIdentifier: unknown,
  currentPostgresMajor: unknown
): SchedulePackageLike | null {
  if (!recoveryIdentityReady(currentSystemIdentifier, currentPostgresMajor)) return null
  let latest: SchedulePackageLike | null = null
  let latestAt = -Infinity
  for (const item of packages) {
    if (item.authenticated !== true || item.database_matches_current !== true) continue
    if (String(item.system_identifier ?? '') !== currentSystemIdentifier) continue
    if (String(item.postgres_major ?? '') !== currentPostgresMajor) continue
    const at = Date.parse(item.created_at)
    if (!Number.isFinite(at) || at <= latestAt) continue
    latest = item
    latestAt = at
  }
  return latest
}

/**
 * True when no eligible base for this Bar is younger than one day.
 * Fails closed (false) when the current identity cannot be confirmed,
 * so an unverifiable read never spawns a base.
 */
export function dailyBaseDue(
  packages: readonly SchedulePackageLike[],
  currentSystemIdentifier: unknown,
  currentPostgresMajor: unknown,
  nowMs: number
): boolean {
  const latest = latestEligibleBase(packages, currentSystemIdentifier, currentPostgresMajor)
  if (!latest) return recoveryIdentityReady(currentSystemIdentifier, currentPostgresMajor)
  const age = nowMs - Date.parse(latest.created_at)
  return !Number.isFinite(age) || age < 0 || age >= DAILY_BASE_INTERVAL_MS
}

/** Stable per-day job identity: same UTC day, same UUID across restarts. */
export function dailyBaseJobId(todayUtc: string): string {
  const hash = createHash('sha256').update(`recovery-base:${todayUtc}`).digest('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}
