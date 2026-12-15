// @ts-check
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Clock3, LayoutGrid, List, MapPinned, RefreshCw, Users } from 'lucide-react'
import { useNavigate } from 'react-router'
import { useAuth } from '../../app-context'
import { createLocalHposFloorApi } from './bar-local/hposFloorApi.js'
import { HposButton, HposEmptyState, HposNotice, HposPageHero, HposStatusBadge } from './HposUi'

const TABLE_STATES = {
  available: { label: 'Available', tone: 'success' },
  occupied: { label: 'Occupied', tone: 'warning' },
  reserved: { label: 'Reserved', tone: 'info' },
  needs_attention: { label: 'Attention', tone: 'danger' }
}

function normalizeTableStatus(rawStatus) {
  if (rawStatus === 'available') return 'available'
  if (rawStatus === 'reserved') return 'reserved'
  if (['needs_attention', 'attention'].includes(rawStatus)) return 'needs_attention'
  return rawStatus ? 'occupied' : 'available'
}

function elapsedMinutes(table) {
  const openedAt = table.tab?.opened_at
  return openedAt ? Math.max(0, Math.floor((Date.now() - new Date(openedAt).getTime()) / 60000)) : 0
}

function TableCard({ table, onAction }) {
  const status = normalizeTableStatus(table.status)
  const state = TABLE_STATES[status] || TABLE_STATES.available
  const tab = table.tab || null
  const elapsed = elapsedMinutes(table)
  return <button type="button" className={`hpos-service-table-card is-${status}`} onClick={() => onAction(table)}>
    <div className="hpos-service-table-card__top"><span className="hpos-service-table-card__name">{table.name || table.table_number || `Table ${table.id}`}</span><HposStatusBadge tone={state.tone}>{state.label}</HposStatusBadge></div>
    <div className="hpos-service-table-card__meta"><span><Users size={15}/>{table.seats || 4} seats</span>{elapsed > 0 && <span className={elapsed > 60 ? 'is-late' : ''}><Clock3 size={15}/>{elapsed} min</span>}</div>
    <strong>{tab?.customer_name || tab?.guest_name || table.reservation?.customer_name || (status === 'available' ? 'Ready for guests' : 'Running check')}</strong>
    <div className="hpos-service-table-card__footer"><span>{tab?.waiter_name || (table.reservation ? `${table.reservation.party_size || '—'} guests · reservation` : status === 'available' ? 'Tap to start a transaction' : 'Server unassigned')}</span><ArrowRight size={16}/></div>
  </button>
}

export default function HposFloorPlan({
  posRoute = '/hpos/pos',
  reservationsRoute = null,
  outletId = null,
  contextLabel = 'Floor plan',
  showReservations = true
}) {
  const navigate = useNavigate()
  const { user } = useAuth()
  const localAuthority = user?.localAuthority === true
  const localFloorApi = useMemo(() => localAuthority ? createLocalHposFloorApi(window.api.barLocal, { outletId }) : null, [localAuthority, outletId])
  const [tables, setTables] = useState([])
  const [viewMode, setViewMode] = useState('floor')
  const activeOutletRef = useRef(outletId)
  const latestRequestRef = useRef(0)
  const [loading, setLoading] = useState(true)
  const [actionError, setActionError] = useState('')
  // Suspend previous rows when the outlet changes.
  useEffect(() => {
    setTables([])
    setLoading(true)
    activeOutletRef.current = outletId
  }, [outletId])

  const loadTables = useCallback(async ({ quiet = false } = {}) => {
    const requestId = ++latestRequestRef.current
    const requestedOutlet = outletId
    if (!quiet) setLoading(true)
    setActionError('')
    try {
      const rows = localAuthority
        ? await localFloorApi.listTables()
        : await window.api?.pos?.getTablesWithStatus?.(requestedOutlet || null)
      if (requestId !== latestRequestRef.current) return
      if (requestedOutlet !== activeOutletRef.current) return
      if (!Array.isArray(rows)) throw new Error('The floor table list could not be verified. Refresh before seating or opening a table.')
      setTables(rows)
    }
    catch (error) {
      if (requestId !== latestRequestRef.current) return
      if (requestedOutlet !== activeOutletRef.current) return
      setActionError(error?.message || 'The live floor could not be refreshed.')
      setTables([])
    }
    finally { if (requestId === latestRequestRef.current) setLoading(false) }
  }, [outletId, localAuthority, localFloorApi])

  useEffect(() => {
    loadTables()
    const interval = setInterval(() => document.visibilityState === 'visible' && loadTables({ quiet: true }), 10000)
    const onVisible = () => document.visibilityState === 'visible' && loadTables({ quiet: true })
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', onVisible) }
  }, [loadTables])

  const stats = Object.fromEntries(Object.keys(TABLE_STATES).map((status) => [status, tables.filter((table) => normalizeTableStatus(table.status) === status).length]))
  const isLodgeFlow = posRoute === '/pos'
  const resolvedReservationsRoute = reservationsRoute || (isLodgeFlow ? '/food-beverage/floor?tab=reservations' : '/hpos/service')
  const floorDescription = isLodgeFlow
    ? 'A real-time view of available, reserved and occupied tables. Tap a table to start or continue its POS order.'
    : 'A real-time view of available, reserved and occupied tables. Tap a table to start or continue its Till transaction.'
  const openTill = (table) => {
    const tableName = table.table_number || table.name || ''
    const tableOutletId = table.outlet_id || outletId || null
    const tab = table.tab || null
    navigate(posRoute, {
      state: {
        // Keep the explicit envelope so future route state can be extended
        // without making POS guess whether a navigation came from the floor.
        posHandoff: {
          tableId: table.id || null,
          tableName,
          serviceMode: 'table',
          outletId: tableOutletId,
          outletName: table.outlet?.name || null,
          tabId: tab?.id || null,
          tab
        },
        // Top-level aliases preserve compatibility with older POS builds and
        // make this handoff inspectable in router-level integration tests.
        tableName,
        serviceMode: 'table',
        outletId: tableOutletId,
        tabId: tab?.id || null
      }
    })
  }

  return <div className="hpos-page-frame hpos-service-floor">
    <HposPageHero eyebrow={isLodgeFlow ? 'Live outlet floor' : 'Live dining room'} title={contextLabel} description={floorDescription} actions={<div className="flex gap-2">{showReservations && <HposButton onClick={() => navigate(resolvedReservationsRoute)}>Reservations & waitlist</HposButton>}<HposButton icon={RefreshCw} onClick={() => loadTables()} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</HposButton></div>}/>
    <section className="hpos-service-floor-toolbar" aria-label="Floor controls"><div className="hpos-service-floor-stats">{Object.entries(stats).map(([status, count]) => <div key={status} className={`is-${status}`}><span>{TABLE_STATES[status].label}</span><strong>{loading || actionError ? '—' : count}</strong></div>)}</div><div className="hpos-service-view-toggle" aria-label="View mode"><button type="button" className={viewMode === 'floor' ? 'is-active' : ''} onClick={() => setViewMode('floor')}><LayoutGrid size={16}/>Floor</button><button type="button" className={viewMode === 'list' ? 'is-active' : ''} onClick={() => setViewMode('list')}><List size={16}/>List</button></div></section>
    {actionError && <HposNotice tone="error">{actionError}</HposNotice>}
    {loading ? <div className="hpos-service-loading"><RefreshCw className="is-spinning" size={22}/><span>Preparing the dining room…</span></div> : actionError ? <div role="status" className="hpos-service-loading">Floor details are unavailable. Refresh after resolving the error; table counts and occupancy are unverified.</div> : !tables.length ? <HposEmptyState icon={MapPinned} title="No tables configured" description={isLodgeFlow ? 'Add tables from Food & Beverage → Tables & service before service begins.' : 'A manager can add tables from Manage → Floor & Service before service begins.'}/> : viewMode === 'floor' ? <section className="hpos-service-floor-map"><div className="hpos-service-floor-map__label"><span>Main dining room</span><small>Tap a table to start or continue its transaction</small></div><div className="hpos-service-table-grid">{tables.map((table) => <TableCard key={table.id} table={table} onAction={openTill}/>)}</div></section> : <section className="hpos-service-table-list"><table><thead><tr>{['Table', 'Seats', 'Status', 'Guest', 'Server', 'Open time', ''].map((heading) => <th key={heading}>{heading}</th>)}</tr></thead><tbody>{tables.map((table) => { const status = normalizeTableStatus(table.status); const tab = table.tab || {}; const elapsed = elapsedMinutes(table); return <tr key={table.id} onClick={() => openTill(table)}><td><strong>{table.name || table.table_number || `Table ${table.id}`}</strong></td><td>{table.seats || 4}</td><td><HposStatusBadge tone={TABLE_STATES[status].tone}>{TABLE_STATES[status].label}</HposStatusBadge></td><td>{tab.customer_name || tab.guest_name || table.reservation?.customer_name || '—'}</td><td>{tab.waiter_name || (table.reservation ? 'Reservation' : '—')}</td><td className={elapsed > 60 ? 'is-late' : ''}>{elapsed ? `${elapsed} min` : '—'}</td><td><ArrowRight size={16}/></td></tr> })}</tbody></table></section>}
  </div>
}
