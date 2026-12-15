import path from 'node:path'
import { statfs } from 'node:fs/promises'

export const DISK_WARNING_BYTES = 2 * 1024 * 1024 * 1024
export const DISK_CRITICAL_BYTES = 256 * 1024 * 1024

export type DiskStateName = 'ok' | 'warning' | 'critical' | 'unknown'

export interface DiskVolumeSnapshot {
  kind: 'database' | 'backup'
  /** Resolved directory that was probed (role identity for the operator). */
  dir: string
  drive: string | null
  free_bytes: number | null
  state: DiskStateName
}

export interface DiskSnapshot {
  /** Database/WAL volume state — the only volume that pauses trading. */
  state: DiskStateName
  free_bytes: number | null
  /** Backup-only volume state — reported, never blocks trading by itself. */
  backup_state: DiskStateName
  backup_free_bytes: number | null
  volumes: DiskVolumeSnapshot[]
  /** When this snapshot was taken (ISO). */
  checked_at: string
}

const DISK_STATE_SEVERITY: Record<DiskStateName, number> = { ok: 0, warning: 1, unknown: 2, critical: 3 }

/**
 * Per-kind classification (F29): every required volume counts. A healthy
 * database volume must never mask a failed probe on another required
 * volume (e.g. a relocated WAL on its own filesystem) — the worst volume
 * state wins (critical > unknown > warning > ok).
 */
export function classifyDiskVolumes(volumes: DiskVolumeSnapshot[]): {
  state: DiskStateName
  free_bytes: number | null
  backup_state: DiskStateName
  backup_free_bytes: number | null
} {
  const summarise = (kind: 'database' | 'backup') => {
    const rows = volumes.filter((row) => row.kind === kind)
    if (rows.length === 0) return { state: 'unknown' as DiskStateName, free_bytes: null }
    let worst: DiskStateName = 'ok'
    let minFree: number | null = null
    for (const row of rows) {
      const state = row.state ?? classifyDiskState(row.free_bytes)
      if (DISK_STATE_SEVERITY[state] > DISK_STATE_SEVERITY[worst]) worst = state
      if (row.free_bytes !== null && (minFree === null || row.free_bytes < minFree)) minFree = row.free_bytes
    }
    return { state: worst, free_bytes: minFree }
  }
  const database = summarise('database')
  const backup = summarise('backup')
  return { state: database.state, free_bytes: database.free_bytes, backup_state: backup.state, backup_free_bytes: backup.free_bytes }
}

export function classifyDiskState(freeBytes: number | null): DiskStateName {
  if (freeBytes === null || !Number.isFinite(freeBytes)) return 'unknown'
  if (freeBytes < DISK_CRITICAL_BYTES) return 'critical'
  if (freeBytes < DISK_WARNING_BYTES) return 'warning'
  return 'ok'
}

export async function checkDiskVolumes(
  volumes: Array<{ kind: 'database' | 'backup'; dir: string }>,
): Promise<DiskSnapshot> {
  const results: DiskVolumeSnapshot[] = []
  for (const volume of volumes) {
    const dir = path.resolve(volume.dir)
    try {
      const stats = await statfs(volume.dir)
      const free = Number(stats.bsize) * Number(stats.bavail)
      const freeBytes = Number.isFinite(free) ? free : null
      results.push({
        kind: volume.kind,
        dir,
        drive: path.parse(dir).root || null,
        free_bytes: freeBytes,
        state: classifyDiskState(freeBytes),
      })
    } catch {
      results.push({ kind: volume.kind, dir, drive: path.parse(dir).root || null, free_bytes: null, state: 'unknown' })
    }
  }
  return {
    ...classifyDiskVolumes(results),
    volumes: results,
    checked_at: new Date().toISOString(),
  }
}
