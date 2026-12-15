import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChefHat, RefreshCw, TableProperties } from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { listRestaurantPrepTickets, listRestaurantTables, updateRestaurantPrepTicket } from '../lib/api'
import DataFreshness from '../components/DataFreshness'
import EmptyState from '../components/EmptyState'

const TONES = { new: 'bg-amber-950/45 text-amber-200', preparing: 'bg-sky-950/45 text-sky-200', ready: 'bg-emerald-950/45 text-emerald-200' }
/** @typedef {{id: string, name: string, area: string | null, seats: number | null, outlet_id: string | null}} RestaurantTableExpectedView */
/** @typedef {{quantity?: number | null, name?: string | null, item_name?: string | null}} RestaurantPrepItemExpectedView */
/** @typedef {{id: string, outlet_id: string, station: string | null, status: 'new' | 'preparing' | 'ready', table_name: string | null, tab_name: string | null, waiter_name: string | null, notes: string | null, items: unknown, created_at: string, updated_at: string}} RestaurantPrepTicketExpectedView */
/** @param {{mode: string}} props */
export default function RestaurantFloorKitchen({ mode }) {
  // AppShell renders this route only after its authenticated-user guard.
  const { user } = /** @type {{user: NonNullable<ReturnType<typeof useAuth>['user']>}} */ (useAuth())
  const [tables, setTables] = useState(/** @type {RestaurantTableExpectedView[]} */ ([]))
  const [tickets, setTickets] = useState(/** @type {RestaurantPrepTicketExpectedView[]} */ ([]))
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState('')
  const [error, setError] = useState('')
  const [updatedAt, setUpdatedAt] = useState(/** @type {string | null} */ (null))
  const load = useCallback(async () => {
    setLoading(true); setError('')
    try {
      const [tableRows, ticketRows] = await Promise.all([listRestaurantTables(user.lodge_id), listRestaurantPrepTickets(user.lodge_id)])
      // Query-cache rows are consumed as expected views without runtime validation.
      setTables(/** @type {RestaurantTableExpectedView[]} */ (tableRows))
      setTickets(/** @type {RestaurantPrepTicketExpectedView[]} */ (ticketRows))
      setUpdatedAt(new Date().toISOString())
    } catch (loadError) { setError((/** @type {{message?: string} | null | undefined} */ (loadError))?.message || 'Restaurant operations could not load.') } finally { setLoading(false) }
  }, [user.lodge_id])
  useEffect(() => { load() }, [load])
  const byTable = useMemo(() => {
    const grouped = /** @type {Map<string, RestaurantPrepTicketExpectedView[]>} */ (new Map())
    for (const ticket of tickets) {
      if (!ticket.table_name) continue
      const key = String(ticket.outlet_id || '') + ':' + ticket.table_name.toLowerCase()
      const group = grouped.get(key) || []
      group.push(ticket)
      grouped.set(key, group)
    }
    return grouped
  }, [tickets])
  /** @param {RestaurantPrepTicketExpectedView} ticket @param {'preparing' | 'ready' | 'served'} status */
  const move = async (ticket, status) => { setSaving(ticket.id); setError(''); try { await updateRestaurantPrepTicket(user.lodge_id, ticket.id, status); await load() } catch (moveError) { setError((/** @type {{message?: string} | null | undefined} */ (moveError))?.message || 'Ticket could not update.') } finally { setSaving('') } }
  const kitchen = mode === 'kitchen'
  return <div className="min-h-screen bg-gray-950 pb-24"><header className="bg-gray-900 px-4 pb-4 pt-12"><div className="flex items-start justify-between gap-3"><div><h1 className="text-lg font-bold text-white">{kitchen ? 'Kitchen' : 'Floor & Service'}</h1><p className="mt-1 text-xs text-gray-400">Live restaurant tables and prep tickets</p><DataFreshness updatedAt={updatedAt} loading={loading} error={error} className="mt-1" /></div><button onClick={load} className="rounded-full bg-white/5 p-2 text-gray-300"><RefreshCw size={18} className={loading ? 'animate-spin' : ''} /></button></div></header><main className="space-y-3 px-4 py-4">{error ? <div className="rounded-2xl border border-red-900 bg-red-950/40 px-4 py-3 text-sm text-red-200">{error}</div> : null}{kitchen ? <>{tickets.length === 0 && !loading ? <EmptyState icon={ChefHat} title="No active kitchen tickets" message="New, preparing, and ready tickets appear here from the live POS workflow." /> : tickets.map((ticket) => <div key={ticket.id} className="rounded-2xl bg-gray-800 p-4"><div className="flex items-start justify-between gap-3"><div><p className="text-sm font-semibold text-white">{ticket.table_name || ticket.tab_name || 'Walk-in ticket'}</p><p className="mt-1 text-xs text-gray-500">{ticket.station} · {ticket.created_at ? Math.max(0, Math.floor((new Date(updatedAt || ticket.created_at).getTime() - new Date(ticket.created_at).getTime()) / 60000)) + ' min · ' : ''}{ticket.waiter_name || 'Unassigned'}</p></div><span className={`rounded-full px-2 py-1 text-[10px] font-semibold uppercase ${TONES[ticket.status] || TONES.new}`}>{ticket.status}</span></div><p className="mt-3 text-sm text-gray-300">{/** @type {RestaurantPrepItemExpectedView[]} */ (ticket.items || []).map((item) => `${item.quantity || 1}× ${item.name || item.item_name || 'Item'}`).join(' · ') || ticket.notes || 'No item detail'}</p><div className="mt-3 flex gap-2">{ticket.status === 'new' && <button disabled={saving === ticket.id} onClick={() => move(ticket, 'preparing')} className="rounded-xl bg-sky-700 px-3 py-2 text-xs font-semibold text-white">Start</button>}{ticket.status === 'preparing' && <button disabled={saving === ticket.id} onClick={() => move(ticket, 'ready')} className="rounded-xl bg-emerald-700 px-3 py-2 text-xs font-semibold text-white">Mark ready</button>}{ticket.status === 'ready' && <button disabled={saving === ticket.id} onClick={() => move(ticket, 'served')} className="rounded-xl bg-gray-700 px-3 py-2 text-xs font-semibold text-white">Mark served</button>}</div></div>)}</> : <>{tables.length === 0 && !loading ? <EmptyState icon={TableProperties} title="No active tables" message="Set up restaurant tables in the POS product to see live floor service here." /> : <div className="grid grid-cols-2 gap-3">{tables.map((table) => { const activeTickets = byTable.get(String(table.outlet_id || '') + ':' + String(table.name).toLowerCase()) || []; const ticket = activeTickets[0]; return <div key={table.id} className={`rounded-2xl p-4 ${ticket ? TONES[ticket.status] || TONES.new : 'bg-gray-800 text-gray-300'}`}><div className="flex justify-between"><p className="text-sm font-bold">{table.name}</p><p className="text-xs">{table.seats} seats</p></div><p className="mt-1 text-xs opacity-75">{table.area || 'Main floor'}</p><p className="mt-3 text-xs font-semibold uppercase">{activeTickets.length > 1 ? activeTickets.length + ' active prep tickets' : ticket ? ticket.status : 'No active prep ticket'}</p></div> })}</div>}</>}</main></div>
}
