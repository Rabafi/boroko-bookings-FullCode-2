// @ts-check
import { useState, useEffect } from 'react'
import { Users, TrendingUp, AlertTriangle, Clock, Award } from 'lucide-react'
import { unpackTransport } from '../../transportUnpack'
import { ErrorNotice } from '../shared/ErrorNotice'
import { useAuth, useSettings } from '../../app-context'
import { createLocalStaffPerformanceApi } from './barLocalStaffPerformanceApi.js'

export default function RestaurantStaffPerformance() {
  const { settings } = useSettings()
  const { user } = useAuth()
  const localAuthority = settings?.authority_mode === 'bar_local'
  const [localRows, setLocalRows] = useState([])
  const [localPeriod, setLocalPeriod] = useState('')
  const currency = localAuthority ? (settings?.currency || 'BWP') : 'P'
  const [shifts, setShifts] = useState([])
  const [orders, setOrders] = useState([])
  const [alerts, setAlerts] = useState([])
  const [ordersComplete, setOrdersComplete] = useState(false)
  const [shiftsAvailable, setShiftsAvailable] = useState(false)
  const [loading, setLoading] = useState(true)
  const [startDate, setStartDate] = useState(new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10))
  const [endDate, setEndDate] = useState(new Date().toISOString().slice(0, 10))
  const [error, setError] = useState('')

  useEffect(() => { loadData() }, [])

  async function loadData() {
    if (startDate > endDate) {
      setError('The start date must be on or before the end date.')
      return
    }
    try {
      setLoading(true)
      setError('')
      if (localAuthority) {
        const api = createLocalStaffPerformanceApi(window.api?.barLocal, { businessId: settings?.lodge_id, outletId: settings?.outlet_id, staffId: user?.id })
        const rows = await api.load(startDate, endDate)
        setLocalRows(rows)
        setLocalPeriod(`${startDate} to ${endDate}`)
        setOrdersComplete(true)
        setShiftsAvailable(true)
        setAlerts([])
        return
      }
      const [s, o, a] = await Promise.allSettled([
        window.api.pos.getShiftHistory(startDate, endDate),
        window.api.pos.getOrders(startDate, endDate),
        window.api.pos.getActiveAlerts()
      ])
      const shiftValue = s.status === 'fulfilled' ? unpackTransport(s.value) : null
      const orderValue = o.status === 'fulfilled' ? unpackTransport(o.value) : null
      const shiftRows = Array.isArray(shiftValue) ? shiftValue : []
      const orderRows = Array.isArray(orderValue) ? orderValue : []
      const shiftReadAvailable = s.status === 'fulfilled' && shiftValue?._available !== false && shiftValue?._source === 'server' && shiftValue?._complete === true
      const orderReadComplete = o.status === 'fulfilled' && orderValue?._available !== false && orderValue?._source === 'server' && orderValue?._complete === true
      setShifts(shiftRows)
      setOrders(orderRows)
      setShiftsAvailable(shiftReadAvailable)
      setOrdersComplete(orderReadComplete)
      setAlerts(Array.isArray(a.value) ? a.value : [])
      if ([s, o, a].some(result => result.status === 'rejected') || !orderReadComplete || !shiftReadAvailable) {
        setError('Staff sales and/or shift evidence is unavailable until the server confirms complete sources. Refresh before relying on this view.')
      }
    } catch (err) {
      if (localAuthority) { setLocalRows([]); setLocalPeriod(''); setOrdersComplete(false); setShiftsAvailable(false) }
      console.error('Failed to load staff performance:', err)
      setError(err.message || 'Could not load staff performance.')
    } finally {
      setLoading(false)
    }
  }

  // Aggregate staff metrics from orders
  const staffMetrics = {}
  if (ordersComplete) orders.forEach(order => {
    const staff = order.staff_name || order.waiter_name || order.waiter || order.cashier_name || order.cashier || 'Unassigned'
    if (!staffMetrics[staff]) {
      staffMetrics[staff] = { name: staff, orders: 0, sales: 0, voids: 0, discounts: 0 }
    }
    staffMetrics[staff].orders++
    staffMetrics[staff].sales += Number(order.total || order.amount || 0)
    if (order.is_voided || order.status === 'voided') staffMetrics[staff].voids++
    if (Number(order.discount_amount || order.discount_total || 0) > 0) staffMetrics[staff].discounts++
  })

  // Shift metrics
  const shiftMetrics = {}
  shifts.forEach(shift => {
    const staff = shift.staff_name || shift.user_name || 'Unknown'
    if (!shiftMetrics[staff]) {
      shiftMetrics[staff] = { name: staff, shifts: 0, hours: 0 }
    }
    shiftMetrics[staff].shifts++
    if (shift.clock_in && shift.clock_out) {
      shiftMetrics[staff].hours += (new Date(shift.clock_out) - new Date(shift.clock_in)) / 3600000
    }
  })

  // Merge metrics
  const allStaff = new Set([...Object.keys(staffMetrics), ...Object.keys(shiftMetrics)])
  const cloudStaffList = Array.from(allStaff).map(name => ({
    name,
    orders: ordersComplete ? (staffMetrics[name]?.orders || 0) : null,
    sales: ordersComplete ? (staffMetrics[name]?.sales || 0) : null,
    voids: ordersComplete ? (staffMetrics[name]?.voids || 0) : null,
    discounts: ordersComplete ? (staffMetrics[name]?.discounts || 0) : null,
    shifts: shiftsAvailable ? (shiftMetrics[name]?.shifts || 0) : null,
    hours: shiftsAvailable ? (shiftMetrics[name]?.hours || 0) : null,
    avgOrder: ordersComplete && staffMetrics[name]?.orders > 0 ? (staffMetrics[name].sales / staffMetrics[name].orders) : null
  })).sort((a, b) => (b.sales ?? -Infinity) - (a.sales ?? -Infinity))
  const staffList = localAuthority ? [...localRows].sort((a, b) => b.salesCents - a.salesCents) : cloudStaffList

  const topSeller = staffList[0]
  const highVoidStaff = ordersComplete ? staffList.filter(s => s.voids > 2) : []
  const totalSales = ordersComplete ? (localAuthority ? staffList.reduce((s, st) => s + st.salesCents, 0) / 100 : staffList.reduce((s, st) => s + (st.sales || 0), 0)) : null
  const totalOrders = ordersComplete ? staffList.reduce((s, st) => s + (st.orders || 0), 0) : null

  return (
    <div className="restaurant-native-page">
      <div className="restaurant-native-hero">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Staff Performance</h1>
          <p className="text-sm text-gray-500 mt-1">{localAuthority ? 'Local outlet activity, signed sales and closed attendance hours' : 'Sales, orders, voids, and staff accountability'}</p>
        </div>
        <div className="flex gap-2 items-end">
          <div>
            <label className="text-xs text-gray-500">From</label>
            <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="bb-input ml-1" disabled={loading} />
          </div>
          <div>
            <label className="text-xs text-gray-500">To</label>
            <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="bb-input ml-1" disabled={loading} />
          </div>
          <button onClick={loadData} className="bb-btn-primary text-sm" disabled={loading}>Load</button>
        </div>
      </div>

      {error && <ErrorNotice className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</ErrorNotice>}
      {localAuthority && localPeriod && !loading && <p className="mb-3 text-sm text-gray-600">Showing local activity for {localPeriod}. Select Load to apply changed dates.</p>}

      {loading ? (
        <div className="restaurant-native-loading">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-[#174c3a] border-t-transparent" />
        </div>
      ) : (
        <div className="space-y-6">
          {/* Leaderboard */}
          <div className="restaurant-native-kpis">
            <div className="bb-card p-4 text-center">
              <Award size={20} className="mx-auto mb-1 text-amber-500" />
              <div className="text-lg font-bold">{ordersComplete ? (topSeller?.name || '-') : 'Unavailable'}</div>
              <div className="text-xs text-gray-500">{localAuthority ? 'Highest net processed' : 'Top Seller'} {ordersComplete && topSeller ? `(${currency} ${topSeller.sales.toFixed(2)})` : '(Unavailable)'}</div>
            </div>
            <div className="bb-card p-4 text-center">
              <TrendingUp size={20} className="mx-auto mb-1 text-emerald-500" />
              <div className="text-xl font-bold">{totalSales == null ? 'Unavailable' : `${currency} ${totalSales.toFixed(2)}`}</div>
              <div className="text-xs text-gray-500">{localAuthority ? 'Net processed including tips' : 'Total Sales'} ({staffList.length} staff)</div>
            </div>
            <div className="bb-card p-4 text-center">
              <Users size={20} className="mx-auto mb-1 text-blue-500" />
              <div className="text-xl font-bold">{totalOrders == null ? 'Unavailable' : totalOrders}</div>
              <div className="text-xs text-gray-500">Total Orders</div>
            </div>
            <div className="bb-card p-4 text-center">
              <AlertTriangle size={20} className="mx-auto mb-1 text-red-500" />
              <div className="text-xl font-bold">{ordersComplete ? highVoidStaff.length : 'Unavailable'}</div>
              <div className="text-xs text-gray-500">High Void Staff</div>
            </div>
          </div>

          {/* Risk panel */}
          {highVoidStaff.length > 0 && (
            <div className="bb-card p-5 border-l-4 border-red-400">
              <h3 className="font-semibold text-sm text-red-700 mb-2">Staff Requiring Attention</h3>
              <div className="flex flex-wrap gap-2">
                {highVoidStaff.map(s => (
                  <span key={s.name} className="bg-red-50 text-red-700 text-xs px-2 py-1 rounded">
                    {s.name}: {s.voids} voids
                  </span>
                ))}
              </div>
            </div>
          )}

          {alerts.filter(alert => !alert.is_resolved).length > 0 && (
            <div className="bb-card p-5 border-l-4 border-amber-400">
              <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-amber-800"><AlertTriangle size={15} /> Open operational alerts</h3>
              <div className="space-y-2">{alerts.filter(alert => !alert.is_resolved).slice(0, 5).map(alert => <div key={alert.id} className="flex items-start justify-between gap-3 text-xs"><span>{alert.message}</span><span className="shrink-0 uppercase text-gray-400">{alert.severity || 'info'}</span></div>)}</div>
            </div>
          )}

          {/* Staff table */}
          <div className="bb-card overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left">
                <tr>
                  <th className="px-4 py-3 font-medium text-gray-600">Staff</th>
                  <th className="px-4 py-3 font-medium text-gray-600 text-right">Shifts</th>
                  <th className="px-4 py-3 font-medium text-gray-600 text-right">{localAuthority ? 'Closed hours' : 'Hours'}</th>
                  <th className="px-4 py-3 font-medium text-gray-600 text-right">Orders</th>
                  <th className="px-4 py-3 font-medium text-gray-600 text-right">Sales</th>
                  <th className="px-4 py-3 font-medium text-gray-600 text-right">{localAuthority ? 'Net / order' : 'Avg Order'}</th>
                  <th className="px-4 py-3 font-medium text-gray-600 text-right">Voids</th>
                  <th className="px-4 py-3 font-medium text-gray-600 text-right">Discounts</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {staffList.length === 0 ? (
                  <tr>
                    <td colSpan="8" className="px-4 py-12 text-center text-gray-500">{localAuthority && !ordersComplete ? 'The local report is unavailable.' : 'No staff data for this period'}</td>
                  </tr>
                ) : staffList.map((staff, i) => (
                  <tr key={staff.id || i} className="hover:bg-gray-50">
                    <td className="px-4 py-3 font-medium">{staff.name}</td>
                    <td className="px-4 py-3 text-right text-gray-600">{staff.shifts == null ? 'Unavailable' : staff.shifts}</td>
                    <td className="px-4 py-3 text-right text-gray-600">{staff.hours == null ? 'Unavailable' : `${staff.hours.toFixed(1)}h`}</td>
                    <td className="px-4 py-3 text-right text-gray-600">{staff.orders == null ? 'Unavailable' : staff.orders}</td>
                    <td className="px-4 py-3 text-right font-medium">{staff.sales == null ? 'Unavailable' : `${currency} ${staff.sales.toFixed(2)}`}</td>
                    <td className="px-4 py-3 text-right text-gray-600">{staff.avgOrder == null ? 'Unavailable' : `${currency} ${staff.avgOrder.toFixed(2)}`}</td>
                    <td className={`px-4 py-3 text-right ${staff.voids != null && staff.voids > 2 ? 'text-red-600 font-medium' : 'text-gray-600'}`}>{staff.voids == null ? 'Unavailable' : staff.voids}</td>
                    <td className={`px-4 py-3 text-right ${staff.discounts != null && staff.discounts > 3 ? 'text-amber-600 font-medium' : 'text-gray-600'}`}>{staff.discounts == null ? 'Unavailable' : staff.discounts}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="restaurant-native-financial-warning">{localAuthority ? 'Signed sales and corrections are attributed to the staff member who processed each entry, and include tips. A correction may therefore be attributed to a different person from the original sale. Hours include closed attendance periods only; open periods are excluded. Figures require a complete local report and are for review, not payroll.' : 'Use this view for coaching and exception review. Sales, order, void and discount figures are withheld until the server confirms a complete POS source. “Unassigned” means an order did not carry a recognised operator name; correct it at the source rather than attributing it by assumption.'}</p>
        </div>
      )}
    </div>
  )
}
