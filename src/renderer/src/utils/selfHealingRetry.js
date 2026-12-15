// @ts-check
import { useEffect, useRef } from 'react'

const DEFAULT_DELAYS = Object.freeze([2000, 5000, 10000, 20000, 30000])

/**
 * Silent auto-retry for read-only loads: while `active` is true, invokes
 * `retry` with capped backoff, immediately on window focus / tab-visible
 * return. Callers gate `active` on their failure state (and on no dirty
 * form / in-flight save), so retries only run while a human is not typing
 * and never touch submit/mutation handlers. The next attempt is scheduled
 * only after the previous attempt settles (one in flight at a time), and
 * the latest `retry` closure is always used via ref.
 *
 * @param {{ active: boolean, retry: () => (void | Promise<unknown>), delays?: readonly number[] }} options
 */
export function useSelfHealingRetry({ active, retry, delays = DEFAULT_DELAYS }) {
  const retryRef = useRef(retry)
  retryRef.current = retry

  useEffect(() => {
    if (!active) return undefined
    let cancelled = false
    let timer = null
    let step = 0
    let inFlight = false
    const schedule = (delay) => {
      if (cancelled) return
      timer = window.setTimeout(() => { void attempt() }, delay)
    }
    const attempt = async () => {
      if (cancelled || inFlight) return
      if (document.visibilityState === 'hidden') {
        schedule(5000)
        return
      }
      inFlight = true
      try {
        await retryRef.current?.()
      } catch {
        /* the caller's own failure state drives the next retry */
      } finally {
        inFlight = false
      }
      if (cancelled) return
      step += 1
      schedule(delays[Math.min(step, delays.length - 1)])
    }
    schedule(delays[0])
    const retrigger = () => {
      if (document.visibilityState === 'hidden') return
      if (timer) window.clearTimeout(timer)
      schedule(400)
    }
    document.addEventListener('visibilitychange', retrigger)
    window.addEventListener('focus', retrigger)
    return () => {
      cancelled = true
      if (timer) window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', retrigger)
      window.removeEventListener('focus', retrigger)
    }
  }, [active, delays])
}
