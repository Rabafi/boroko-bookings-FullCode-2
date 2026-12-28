import { loadCompleteBarList } from '../../../../../shared/barLocalPagination.js'

// Project only the operational status needed by Today. Cash amounts and PINs
// never enter the dashboard, even when a privileged read contains them.
export async function loadTodayTradingStatus(bridge, scope, options = {}) {
  const verify = result => {
    if (result?.complete !== true || result.pagination?.has_more !== false
      || !Array.isArray(result.unavailable) || result.unavailable.length
      || result.scope?.business_id !== scope.businessId || result.scope?.outlet_id !== scope.outletId
      || result.scope?.actor_staff_id !== scope.actorId
      || (scope.deviceId && result.scope?.device_id !== scope.deviceId)) throw new Error('The outlet status could not be verified.')
    return result
  }
  const collect = async (fn, allowed) => {
    if (!allowed) return { state: 'denied' }
    try { return { state: 'ok', value: await fn() } } catch { return { state: 'failed' } }
  }
  const [shift, drawer, staff, attendance] = await Promise.all([
    collect(async () => {
      const data = verify(await bridge.query('cashup.mine', { outlet_id: scope.outletId })).data
      if (!data || !('shift' in data)) throw new Error('Incomplete shift')
      if (data.shift == null || data.shift.status === 'closed') return 'closed'
      if (data.shift.status !== 'open' || data.shift.staff_id !== scope.actorId) throw new Error('Invalid shift')
      return 'open'
    }, options.canViewPos),
    collect(async () => {
      const data = verify(await bridge.query('drawer.period', { outlet_id: scope.outletId })).data
      if (!data || !('period' in data)) throw new Error('Incomplete drawer')
      const status = data.period?.status
      if (data.period == null) return 'closed'
      if (!['open', 'submitted', 'approved', 'rejected'].includes(status)) throw new Error('Invalid drawer')
      return status
    }, options.canViewPos && options.sharedDrawer),
    collect(async () => {
      const rows = await loadCompleteBarList(async (name, filters) => {
        const result = await bridge.query(name, filters)
        // The list helper follows cursors. Each page must still match scope.
        if (result?.scope?.business_id !== scope.businessId || result?.scope?.outlet_id !== scope.outletId
          || result?.scope?.actor_staff_id !== scope.actorId
          || (scope.deviceId && result?.scope?.device_id !== scope.deviceId)) throw new Error('Invalid staff scope')
        return result
      }, 'cashup.delegated_candidates', { outlet_id: scope.outletId })
      if (rows.some(row => typeof row.display_name !== 'string' || !row.display_name.trim() || !row.staff_id)) throw new Error('Invalid staff')
      return [...new Map(rows.map(row => [row.staff_id, row.display_name])).values()]
    }, options.canViewStaff),
    collect(async () => {
      const data = verify(await bridge.query('workforce.attendance.current', { outlet_id: scope.outletId })).data
      if (!Array.isArray(data) || data.some(row => row.status !== 'open' || !row.staff_id
        || typeof row.display_name !== 'string' || !row.display_name.trim())) throw new Error('Invalid attendance')
      return [...new Map(data.map(row => [row.staff_id, row.display_name])).values()]
    }, options.canViewAttendance),
  ])
  if (staff.state === 'ok' && shift.state === 'ok' && shift.value === 'open' && options.actorName) {
    staff.value = [...new Set([...staff.value, options.actorName])]
  }
  return { shift, drawer, staff, attendance }
}
