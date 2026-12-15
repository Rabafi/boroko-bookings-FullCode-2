// @ts-check
import { useCallback, useEffect, useRef, useState } from 'react'
import { createScopedReadGuard } from './adminApi'

/**
 * Scoped read for one panel (CC04). The loader returns a decoded result
 * ({ok:true,value} | {ok:false,error}); a thrown error is treated as a
 * transport failure. Results and loading transitions apply only while the
 * request is still the current key+sequence, and a saved value is exposed
 * only when its key matches the current key during render.
 *
 * @template T
 * @param {string|null} key canonical scope key, or null when no read is wanted
 * @param {(key: string) => Promise<{ok: true, value: T}|{ok: false, error: {message?: string}}>} load
 * @param {{enabled?: boolean}} [options]
 */
export function useScopedRead(key, load, { enabled = true } = {}) {
  const guardRef = useRef(null)
  if (!guardRef.current) guardRef.current = createScopedReadGuard()
  const loadRef = useRef(load)
  loadRef.current = load
  const keyRef = useRef(key)
  // Invalidate synchronously when the scope changes, before effects run, so
  // a stale A response can never land after navigation to B.
  if (keyRef.current !== key) {
    keyRef.current = key
    guardRef.current.invalidate()
  }
  const [state, setState] = useState({ key: null, data: null, error: null, loading: false })

  const reload = useCallback(async () => {
    if (!key) return
    const guard = guardRef.current
    const request = guard.begin(key)
    setState((current) => ({
      key,
      data: current.key === key ? current.data : null,
      error: null,
      loading: true
    }))
    try {
      const result = await loadRef.current(key)
      if (!guard.isCurrent(request)) return result
      if (result && result.ok === false) {
        setState({ key, data: null, error: result.error?.message || 'Read failed', loading: false })
      } else {
        setState({ key, data: result?.value ?? null, error: null, loading: false })
      }
      return result
    } catch (error) {
      if (!guard.isCurrent(request)) return undefined
      setState({ key, data: null, error: error?.message || 'Read failed', loading: false })
      return undefined
    }
  }, [key])

  useEffect(() => {
    if (!enabled || !key) {
      guardRef.current.invalidate()
      return undefined
    }
    reload()
    return () => { guardRef.current.invalidate() }
  }, [enabled, key, reload])

  const isCurrentKey = state.key === key
  return {
    data: isCurrentKey ? state.data : null,
    error: isCurrentKey ? state.error : null,
    loading: enabled && !!key ? (!isCurrentKey || state.loading) : false,
    reload
  }
}
