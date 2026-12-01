// @ts-check
import { useEffect, useState } from 'react'
import { useAccess } from '../../app-context'

/**
 * Shared F&B outlet context: one slim selector used by Today, floor, POS
 * handoffs, inventory/expense bridges, and planning views. The value is
 * lifted to the hub via onChange and persisted in the URL (?outlet=) so
 * filter context survives navigation back to F&B.
 *
 * Outlet access semantics:
 *   - allowedOutletIds === null  -> resolved unrestricted role (all outlets)
 *   - allowedOutletIds === array  -> restricted to those outlets
 *   - allowedOutletIds === undefined -> access data not yet resolved
 *
 * A failed read is distinguished from a successful empty list via `readError`.
 */
export default function FnbOutletContext({ value, onChange, allowedOutletIds }) {
  const access = useAccess()
  const resolvedAllowed = (allowedOutletIds !== undefined ? allowedOutletIds : access?.allowedOutletIds)
  const accessUnresolved = resolvedAllowed === undefined

  const [outlets, setOutlets] = useState(/** @type {unknown[]} */ ([]))
  const [loading, setLoading] = useState(true)
  const [readError, setReadError] = useState(/** @type {string} */ (''))
  const [accessReady, setAccessReady] = useState(false)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setLoading(true)
      setReadError('')
      try {
        const rows = await window.api?.outlets?.getAll?.()
        if (cancelled) return
        if (!Array.isArray(rows)) throw new Error('Outlet list unavailable.')
        setOutlets(rows)
      } catch (e) {
        if (cancelled) return
        const errView = /** @type {{message?: unknown} | null | undefined} */ (e)
        setOutlets([])
        setReadError(String(errView?.message || 'Could not load outlets. Retry.'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  // Track whether access data has resolved.
  useEffect(() => {
    if (accessUnresolved) {
      setAccessReady(false)
    } else {
      setAccessReady(true)
    }
  }, [accessUnresolved])

  // Eligible outlets according to the access model.
  const eligible = (Array.isArray(outlets) ? outlets : []).filter((outlet) => {
    if (resolvedAllowed === null) return true // unrestricted
    if (!Array.isArray(resolvedAllowed)) return false // unresolved -> none eligible until resolved
    return resolvedAllowed.map(String).includes(String(outlet?.id))
  })

  // Auto-select a single eligible outlet when the route has no explicit choice.
  useEffect(() => {
    if (loading || readError || accessUnresolved) return
    if (value) return // explicit choice present
    if (eligible.length === 1) {
      onChange?.(eligible[0].id)
    }
  }, [loading, readError, accessUnresolved, value, eligible, onChange])

  const showLoading = loading || accessUnresolved
  const showRetry = !!readError && !loading
  const showChoose = !showLoading && !readError && eligible.length > 1 && !value

  if (showLoading) {
    return (
      <label className="flex min-w-[200px] flex-col gap-1 text-xs font-semibold text-slate-600">
        <span>Outlet</span>
        <select aria-label="Outlet context" className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800" disabled value="">
          <option value="">Loading outlets…</option>
        </select>
        <span className="font-normal text-slate-500">Loading outlet access…</span>
      </label>
    )
  }

  if (showRetry) {
    return (
      <div className="flex min-w-[200px] flex-col gap-1 text-xs font-semibold text-slate-600">
        <span>Outlet</span>
        <button type="button" onClick={() => window.location.reload()} className="min-h-[44px] rounded-xl border border-amber-300 bg-amber-50 px-3 text-sm font-semibold text-amber-900">
          Retry loading outlets
        </button>
        <span className="font-normal text-amber-700">{readError}</span>
      </div>
    )
  }

  return (
    <label className="flex min-w-[200px] flex-col gap-1 text-xs font-semibold text-slate-600">
      <span>Outlet</span>
      <select
        aria-label="Outlet context"
        className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
        value={value || ''}
        onChange={(e) => onChange?.(e.target.value || null)}
        disabled={false}
      >
        {/* All outlets is safe only for unrestricted roles with a verified read. */}
        {resolvedAllowed === null && <option value="">All outlets</option>}
        {eligible.length === 0 && <option value="">Choose an outlet</option>}
        {eligible.map((outlet) => (
          <option key={outlet.id} value={outlet.id}>{outlet.name || 'Outlet'}</option>
        ))}
      </select>
      <span className="font-normal text-slate-500">
        {showChoose ? 'Select an outlet to continue.' : 'Shared across Today, floor, reports, and planning.'}
      </span>
    </label>
  )
}