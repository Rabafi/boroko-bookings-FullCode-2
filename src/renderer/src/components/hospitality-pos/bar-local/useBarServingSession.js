import { useEffect, useRef, useState } from 'react'

// The signed-in desktop identity can differ from the verified Till operator.
// A cleared or failed operator must never inherit the desktop identity.
export function useBarServingSession(localAuthority, settings, user) {
  const businessId = String(settings?.business_id || settings?.lodge_id || user?.lodge_id || '')
  const outletId = String(settings?.outlet_id || '')
  const deviceId = String(settings?.device_id || '')
  const baseStaffId = String(user?.id || '')
  const epoch = settings?.authority_epoch
  const scope = JSON.stringify([localAuthority, businessId, outletId, deviceId, baseStaffId, epoch ?? null])
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const sequence = useRef(0)
  const [snapshot, setSnapshot] = useState(null)
  useEffect(() => {
    if (!localAuthority) return
    let active = true
    let locked = false
    const refresh = async () => {
      if (locked) return
      const request = ++sequence.current
      try {
        const session = await window.api?.barLocal?.getServingSession?.()
        if (!active || request !== sequence.current || scopeRef.current !== scope) return
        const valid = session && ['base', 'operator'].includes(session.kind)
          && session.business_id === businessId && session.outlet_id === outletId && session.device_id === deviceId
          && (epoch == null || session.authority_epoch === epoch)
          && typeof session.staff?.staff_id === 'string' && Boolean(session.staff.staff_id)
          && typeof session.staff.role === 'string' && Array.isArray(session.staff.capabilities)
          && (session.kind !== 'base' || session.staff.staff_id === baseStaffId)
        if (!valid) locked = true
        setSnapshot({ scope, session: valid ? session : null })
      } catch {
        if (active && request === sequence.current && scopeRef.current === scope) {
          locked = true
          setSnapshot({ scope, session: null })
        }
      }
    }
    const clear = () => {
      locked = true
      sequence.current += 1
      setSnapshot({ scope, session: null })
    }
    const activated = () => {
      locked = false
      setSnapshot({ scope, session: null })
      void refresh()
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 5000)
    window.addEventListener('focus', refresh)
    window.addEventListener('bar-till-operator-cleared', clear)
    window.addEventListener('bar-till-operator-activated', activated)
    return () => {
      active = false
      sequence.current += 1
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('bar-till-operator-cleared', clear)
      window.removeEventListener('bar-till-operator-activated', activated)
    }
  }, [localAuthority, scope, businessId, outletId, deviceId, baseStaffId, epoch])
  return localAuthority && snapshot?.scope === scope ? snapshot.session : null
}
