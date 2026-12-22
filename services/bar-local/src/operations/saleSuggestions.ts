import type { Pool } from '../pg.js'

/** Rebuild disposable projections away from sale and input transactions. */
export function startSaleSuggestionRebuild(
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
        if (allowWrites()) await client.query('SELECT bar_local.service_refresh_sale_suggestions()')
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw error
      } finally { client.release() }
    })().catch(() => {
      // The optional projection remains unavailable until a successful rebuild.
      logger?.error?.({ event: 'sales_suggestions.rebuild_failed' })
    }).finally(() => { active = null })
  }
  const initial = setTimeout(tick, 10000)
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
