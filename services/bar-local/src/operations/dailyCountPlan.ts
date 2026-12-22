import type { Pool } from '../pg.js'

/** Prepare local review jobs away from trading transactions. */
export function startDailyCountPlan(
  pool: Pool,
  allowWrites: () => boolean,
  logger?: { error?(record: Record<string, unknown>): void }
): () => Promise<void> {
  let stopped = false
  let active: Promise<void> | null = null
  const tick = () => {
    if (stopped || active || !allowWrites()) return
    active = (async () => {
      const client = await pool.connect()
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
        await client.query("SET LOCAL statement_timeout = '10s'")
        await client.query("SET LOCAL lock_timeout = '250ms'")
        if (allowWrites()) await client.query('SELECT bar_local.service_prepare_daily_count_plan()')
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw error
      } finally { client.release() }
    })().catch(() => {
      logger?.error?.({ event: 'daily_count_plan.prepare_failed' })
    }).finally(() => { active = null })
  }
  const initial = setTimeout(tick, 15000)
  const interval = setInterval(tick, 60000)
  initial.unref?.()
  interval.unref?.()
  return async () => {
    stopped = true
    clearTimeout(initial)
    clearInterval(interval)
    await active
  }
}
