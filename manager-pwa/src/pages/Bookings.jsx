// @ts-check
import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { useSearchParams } from 'react-router'
import { useAuth } from '../contexts/AuthContext'
import { CalendarClock, ChevronLeft, ChevronRight, RefreshCw, Search, X } from 'lucide-react'
import { addDays, format, isValid, parseISO } from 'date-fns'
import { FRONT_DESK_ONLY_MESSAGE, listBookings, listRooms } from '../lib/api'
import { businessDate, titleCase } from '../lib/format'
import { useSheetDismiss } from '../lib/useSheetDismiss'
import { readCacheEntry } from '../lib/runtime'
import DataFreshness from '../components/DataFreshness'
import EmptyState from '../components/EmptyState'
import MobileBoundaryNotice from '../components/MobileBoundaryNotice'

/** @typedef {'today'|'in_house'|'arrivals'|'departures'|'pending_online'|'overdue'|'upcoming'|'all'} BookingFilter */
/** @typedef {{id: string|number, room_id?: string|number|null, guest_name?: string|null, room_number?: string|number|null, invoice_number?: string|null, is_exclusive_event?: boolean|null, check_in: string, check_out: string, status: keyof typeof STATUS_COLOR, source?: string|null, payment_status: keyof typeof PAY_COLOR, total_amount?: number|string|null, charges_total?: number|string|null, amount_paid?: number|string|null}} BookingExpectedView */
/** @typedef {{id: string|number, room_number: string|number}} BookingRoomExpectedView */
/** @typedef {{label: string, rows: BookingExpectedView[]}} BookingGroup */

const STATUS_COLOR = {
  confirmed: 'bg-blue-900/50 text-blue-300',
  checked_in: 'bg-green-900/50 text-green-300',
  checked_out: 'bg-gray-800 text-gray-400',
  cancelled: 'bg-red-900/30 text-red-400',
  no_show: 'bg-yellow-900/30 text-yellow-400',
  pending: 'bg-amber-950/60 text-amber-300'
}

const PAY_COLOR = {
  paid: 'bg-green-900/50 text-green-400',
  partial: 'bg-yellow-900/50 text-yellow-400',
  unpaid: 'bg-red-900/30 text-red-400'
}

/** @typedef {'today'|'in_house'|'arrivals'|'departures'|'pending_online'|'overdue'|'upcoming'|'all'} BookingFilter */
/** @typedef {'list'|'calendar'} BookingViewMode */
/** @typedef {{id: string, room_id?: string|null, check_in: string, check_out: string, guest_name?: string|null, status: string, payment_status: string, source?: string|null, total_amount?: unknown, charges_total?: unknown, amount_paid?: unknown}} BookingExpectedView */
/** @typedef {{id: string, room_number?: string|null}} BookingRoomExpectedView */
/** @typedef {{label: string, rows: BookingExpectedView[]}} BookingGroupExpectedView */

/** @type {[BookingFilter, string][]} */
const FILTERS = [
  ['today', 'Today'],
  ['in_house', 'In-house'],
  ['arrivals', 'Arrivals'],
  ['departures', 'Departures'],
  ['pending_online', 'Online'],
  ['overdue', 'Overdue'],
  ['upcoming', 'Upcoming'],
  ['all', 'All']
])

/** @param {string|null} value @returns {BookingFilter} */
function normalizeFilter(value) {
  return FILTERS.some(([id]) => id === value) ? /** @type {BookingFilter} */ (value) : 'today'
}

/** @param {BookingExpectedView} booking @param {BookingFilter} filter @param {string} today @returns {boolean} */
function matchesFilter(booking, filter, today) {
  const status = booking.status || ''
  const active = status !== 'cancelled'
  if (filter === 'today') return active && (booking.check_in === today || booking.check_out === today)
  if (filter === 'in_house') return active && status === 'checked_in'
  if (filter === 'arrivals') return active && booking.check_in === today
  if (filter === 'departures') return active && booking.check_out === today
  if (filter === 'pending_online') return active && booking.source === 'online' && status === 'pending'
  if (filter === 'overdue') return active && status === 'checked_in' && booking.check_out < today
  if (filter === 'upcoming') return active && booking.check_in > today && ['confirmed', 'pending'].includes(status)
  return true
}

/** @param {string} dayKey @param {number} days @returns {string} */
function addDaysKey(dayKey, days) {
  return format(addDays(parseISO(dayKey), days), 'yyyy-MM-dd')
}

/** @param {BookingExpectedView} booking @param {string} today @param {string} tomorrow @returns {string} */
function getBookingGroup(booking, today, tomorrow) {
  const status = booking.status || ''
  if (status === 'checked_in' && booking.check_out < today) return 'Overdue'
  if (booking.check_in === today || booking.check_out === today) return 'Today'
  if (booking.check_in === tomorrow || booking.check_out === tomorrow) return 'Tomorrow'
  if (booking.check_in > tomorrow) return 'Upcoming'
  if (status === 'checked_in') return 'In-house'
  return 'Earlier'
}

const GROUP_ORDER = ['Overdue', 'Today', 'Tomorrow', 'Upcoming', 'In-house', 'Earlier']

/** @param {{compact?: boolean}} props */
function FrontDeskNotice({ compact = false }) {
  return (
    <div className={`rounded-xl border border-yellow-800 bg-yellow-950/40 ${compact ? 'px-3 py-2' : 'px-3 py-3'}`}>
      <p className="text-xs font-semibold uppercase tracking-wide text-yellow-300">Front Desk only</p>
      <p className="mt-1 text-sm text-yellow-100">{FRONT_DESK_ONLY_MESSAGE}</p>
    </div>
  )
}

/** @param {{booking: BookingExpectedView, onClose: () => void}} props */
function BookingSheet({ booking, onClose }) {
  let nights = 0
  if (booking.check_in && booking.check_out) {
    // Keep the original input-property and Date evaluation order while making
    // the existing Date numeric coercions explicit for the checker.
    const checkOutDate = new Date(booking.check_out)
    const checkInDate = new Date(booking.check_in)
    nights = Math.round((+checkOutDate - +checkInDate) / 86400000)
  }

  return (
    <div className="fixed inset-0 z-[70] flex flex-col justify-end bg-black/60" onClick={onClose}>
      <div className="bg-gray-900 rounded-t-3xl p-5 pb-28 max-h-[90vh] overflow-y-auto overscroll-contain" onClick={(event) => event.stopPropagation()}>
        <div className="w-10 h-1 bg-gray-700 rounded-full mx-auto mb-4" />
        <div className="flex items-start justify-between mb-4">
          <div>
            <h2 className="text-lg font-bold text-white">{booking.guest_name || 'Guest'}</h2>
            <p className="text-xs text-gray-300">{booking.is_exclusive_event ? 'Property-wide booking' : booking.room_number ? `Room ${booking.room_number}` : booking.room_id == null ? 'No room assigned' : 'Room assigned'}{booking.invoice_number ? ` · ${booking.invoice_number}` : ''}</p>
            <p className="text-xs text-gray-400">
              {nights} night{nights !== 1 ? 's' : ''} · Check-in {format(parseISO(booking.check_in), 'd MMM yyyy')} → {format(parseISO(booking.check_out), 'd MMM yyyy')}
            </p>
            {booking.source === 'online' && booking.status === 'pending' && (
              <p className="text-xs text-amber-300 mt-2">This is an online booking request. Front desk still needs to accept it before operations should rely on it.</p>
            )}
          </div>
          <button type="button" aria-label="Close booking details" onClick={onClose} className="p-2 text-gray-400"><X size={20} /></button>
        </div>

        <div className="bg-gray-800 rounded-xl p-3 mb-4 space-y-2">
          <div className="flex justify-between text-sm"><span className="text-gray-400">Status</span><span className={`px-2 py-0.5 rounded-full text-xs ${STATUS_COLOR[/** @type {keyof typeof STATUS_COLOR} */ (booking.status)]}`}>{booking.status}</span></div>
          <div className="flex justify-between text-sm"><span className="text-gray-400">Booking source</span><span className="text-white">{booking.source === 'online' ? 'Online request' : 'Front desk booking'}</span></div>
          <div className="flex justify-between text-sm"><span className="text-gray-400">Total</span><span className="text-white font-semibold">P {(Number(booking.total_amount || 0) + Number(booking.charges_total || 0)).toLocaleString()}</span></div>
          <div className="flex justify-between text-sm"><span className="text-gray-400">Paid</span><span className="text-green-400">P {Number(booking.amount_paid || 0).toLocaleString()}</span></div>
          <div className="flex justify-between text-sm"><span className="text-gray-400">Balance</span><span className="text-yellow-400">P {Math.max(0, Number(booking.total_amount || 0) + Number(booking.charges_total || 0) - Number(booking.amount_paid || 0)).toLocaleString()}</span></div>
          <div className="flex justify-between text-sm"><span className="text-gray-400">Payment</span><span className={`px-2 py-0.5 rounded-full text-xs ${PAY_COLOR[/** @type {keyof typeof PAY_COLOR} */ (booking.payment_status)]}`}>{booking.payment_status}</span></div>
        </div>

        <FrontDeskNotice />
      </div>
    </div>
  )
}

/** @param {{bookings: BookingExpectedView[], rooms: BookingRoomExpectedView[], onSelectBooking: (booking: BookingExpectedView) => void}} props */
function CalendarView({ bookings, rooms, onSelectBooking }) {
  const today = new Date()
  today.setHours(0, 0, 0, 0)

/** @param {BookingExpectedView[]} bookings @param {string[]} dates */
function layoutRoomStays(bookings, dates) {
  /** @type {number[]} */
  const laneEnds = []
  const stays = [...bookings].sort((left, right) => left.check_in.localeCompare(right.check_in)).map((booking) => {
    const start = dates.findIndex((date) => date >= booking.check_in)
    const checkout = dates.findIndex((date) => date >= booking.check_out)
    const end = checkout === -1 ? dates.length : checkout
    const openLane = laneEnds.findIndex((laneEnd) => laneEnd <= start)
    const lane = openLane === -1 ? laneEnds.length : openLane
    laneEnds[lane] = end
    return { booking, start, end, lane }
  })
  return { stays, laneCount: Math.max(1, laneEnds.length) }
}

/**
 * @param {{bookings: BookingExpectedView[], rooms: BookingRoomExpectedView[], search: string, today: string, weekStart: string,
 * onChangeWeek: (date: string) => void, onSelectBooking: (booking: BookingExpectedView) => void}} props
 */
function CalendarView({ bookings, rooms, search, today, weekStart, onChangeWeek, onSelectBooking }) {
  const [agendaDate, setAgendaDate] = useState('')
  const dates = Array.from({ length: CALENDAR_DAYS }, (_, index) => addDaysKey(weekStart, index))
  const firstDay = parseISO(weekStart)
  const lastDay = parseISO(dates[dates.length - 1])
  const range = `${format(firstDay, firstDay.getFullYear() === lastDay.getFullYear() ? 'd MMM' : 'd MMM yyyy')} – ${format(lastDay, 'd MMM yyyy')}`

  const { roomStays, otherStays, visibleStays } = useMemo(() => {
    const afterWeek = addDaysKey(weekStart, CALENDAR_DAYS)
    const roomIds = new Set(rooms.map((room) => String(room.id)))
    /** @type {Map<string, BookingExpectedView[]>} */
    const roomStays = new Map()
    /** @type {BookingExpectedView[]} */
    const otherStays = []
    const visibleStays = bookings.filter((booking) =>
      booking.status !== 'cancelled' &&
      /^\d{4}-\d{2}-\d{2}$/.test(booking.check_in) && /^\d{4}-\d{2}-\d{2}$/.test(booking.check_out) &&
      booking.check_in < booking.check_out && booking.check_in < afterWeek && booking.check_out > weekStart
    )
    for (const booking of visibleStays) {
      const roomId = String(booking.room_id ?? '')
      if (!roomIds.has(roomId)) {
        otherStays.push(booking)
      } else {
        const stays = roomStays.get(roomId) || []
        stays.push(booking)
        roomStays.set(roomId, stays)
      }
    }
    return { roomStays, otherStays, visibleStays }
  }, [bookings, rooms, weekStart])

  const searchActive = Boolean(search.trim())
  const matchCount = searchActive ? visibleStays.filter((booking) => matchesGuest(booking, search)).length : 0
  const weekButton = 'flex h-11 w-11 items-center justify-center rounded-lg bg-gray-800 text-white hover:bg-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-400'

  return (
    <section aria-label="Room booking calendar" className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4">
        <h2 aria-live="polite" className="text-sm font-semibold text-white">{range}</h2>
        <div className="flex items-center gap-1">
          <button type="button" className={weekButton} aria-label="Previous week" onClick={() => onChangeWeek(addDaysKey(weekStart, -CALENDAR_DAYS))}><ChevronLeft size={18} /></button>
          <button type="button" className="h-11 rounded-lg bg-gray-800 px-3 text-sm font-medium text-white hover:bg-gray-700" onClick={() => onChangeWeek(today)}>Today</button>
          <button type="button" className={weekButton} aria-label="Next week" onClick={() => onChangeWeek(addDaysKey(weekStart, CALENDAR_DAYS))}><ChevronRight size={18} /></button>
        </div>
      </div>

      <label className="flex items-center justify-between gap-2 px-4 text-xs text-gray-300">
        Jump to date
        <input type="date" max="9999-12-17" value={weekStart} onChange={(event) => {
          if (event.currentTarget.value && event.currentTarget.validity.valid) {
            setAgendaDate('')
            onChangeWeek(event.currentTarget.value)
          }
        }} className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-white [color-scheme:dark]" />
      </label>
      {dates.includes(agendaDate) && (
        <section className="space-y-2 px-4" aria-label="Selected day agenda">
          {['Arrivals', 'Departures', 'Pending requests'].map((label) => {
            const rows = bookings.filter((booking) => booking.status !== 'cancelled' && (
              label === 'Departures' ? booking.check_out === agendaDate
                : booking.check_in === agendaDate && (label === 'Pending requests'
                  ? booking.source === 'online' && booking.status === 'pending'
                  : !(booking.source === 'online' && booking.status === 'pending'))
            ))
            return <div key={label}><h3 className="text-sm text-gray-300">{label} ({rows.length})</h3>{rows.map((booking) => <BookingRow key={booking.id} booking={booking} onSelectBooking={onSelectBooking} />)}</div>
          })}
        </section>
      )}
      {searchActive && <p role="status" className="px-4 text-xs text-gray-300">{matchCount} {matchCount === 1 ? 'match' : 'matches'} this week. Other stays remain visible.</p>}
      {(bookings.length >= 10000 || rooms.length >= 200) && <p role="status" className="px-4 text-xs text-amber-300">The calendar reached its data limit. Some stays or rooms may be missing.</p>}
      {rooms.length > 0 ? (
        <>
          <p className="px-4 text-xs text-gray-400 sm:hidden">Swipe to see all seven days.</p>
          <div className="overflow-x-auto px-4">
            <div className="min-w-[40rem] space-y-1">
              <div className={CALENDAR_GRID}>
                <div className="sticky left-0 z-10 bg-gray-950 py-2 text-xs font-medium text-gray-400">Room</div>
                {dates.map((date) => (
                  <button type="button" key={date} aria-pressed={agendaDate === date} onClick={() => setAgendaDate(agendaDate === date ? '' : date)} aria-current={date === today ? 'date' : undefined} className={`rounded-lg py-2 text-center text-xs font-semibold ${date === today || agendaDate === date ? 'bg-emerald-900 text-emerald-100' : 'text-gray-400'}`}>
                    {format(parseISO(date), 'EEE d')}
                  </button>
                ))}
              </div>
              {rooms.map((room) => {
                const { stays, laneCount } = layoutRoomStays(roomStays.get(String(room.id)) || [], dates)
                return (
                  <div
                    key={index}
                    onClick={() => onSelectBooking(activeBooking)}
                    style={{ gridColumn: `span ${span}` }}
                    className="z-0"
                  >
                    <div className={`cursor-pointer h-full rounded-xl px-2 py-1 flex items-center hover:opacity-80 ${STATUS_COLOR[/** @type {keyof typeof STATUS_COLOR} */ (activeBooking.status)] || 'bg-blue-900/50 text-blue-300'}`}>
                      <span className="text-[11px] font-semibold truncate block">{activeBooking.guest_name || 'Guest'}</span>
                    </div>
                    {dates.map((date, index) => (
                      <div key={date} aria-hidden="true" className={`rounded-md border border-gray-800 ${date === today ? 'bg-emerald-950/50' : 'bg-gray-900'}`} style={{ gridColumn: index + 2, gridRow: `1 / span ${laneCount}` }} />
                    ))}
                    {stays.map(({ booking, start, end, lane }) => {
                      const status = titleCase(booking.status || 'Unknown')
                      const matched = searchActive && matchesGuest(booking, search)
                      return (
                        <button
                          key={booking.id}
                          type="button"
                          aria-label={`${booking.guest_name || 'Guest'}, room ${room.room_number}, ${status}, ${booking.check_in} to ${booking.check_out}`}
                          onClick={() => onSelectBooking(booking)}
                          className={`z-[1] min-w-0 rounded-lg px-2 py-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-white ${STATUS_COLOR[booking.status] || 'bg-gray-800 text-gray-300'} ${matched ? 'ring-2 ring-inset ring-emerald-300' : ''}`}
                          style={{ gridColumn: `${start + 2} / ${end + 2}`, gridRow: lane + 1 }}
                        >
                          <span className="block truncate text-xs font-semibold">{booking.guest_name || 'Guest'}</span>
                          <span className="block truncate text-[10px]">{status}</span>
                        </button>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          </div>
        </>
      ) : <p className="px-4 text-sm text-gray-400">No rooms to display.</p>}
      {visibleStays.length === 0 && rooms.length > 0 && <p className="px-4 text-sm text-gray-400">No recorded stays this week.</p>}
      {otherStays.length > 0 && (
        <section className="space-y-2 px-4" aria-label="Bookings outside the room grid">
          <h3 className="text-sm font-semibold text-white">Bookings outside the room grid</h3>
          {otherStays.map((booking) => (
            <div key={booking.id} className={searchActive && matchesGuest(booking, search) ? 'rounded-2xl ring-2 ring-emerald-300' : ''}>
              <p className="mb-1 text-xs text-gray-400">{booking.is_exclusive_event ? "Property-wide" : booking.room_id == null ? "No room assigned" : "Room absent from this grid"}</p><BookingRow booking={booking} onSelectBooking={onSelectBooking} />
            </div>
          ))}
        </section>
      )}
    </section>
  )
}

/** @param {{booking: BookingExpectedView, onSelectBooking: (booking: BookingExpectedView) => void}} props */
function BookingRow({ booking, onSelectBooking }) {
  return (
    <button key={booking.id} onClick={() => onSelectBooking(booking)} className="w-full bg-gray-800 rounded-2xl p-4 text-left active:scale-[0.98] transition-transform">
      <div className="flex items-start justify-between mb-2">
        <div className="min-w-0">
          <p className="text-white font-semibold text-sm">{booking.guest_name || 'Guest'}</p>
          {booking.source === 'online' && booking.status === 'pending' && (
            <p className="text-[11px] text-amber-300 mt-1">Online request waiting for front desk confirmation</p>
          )}
        </div>
        <span className={`text-xs px-2 py-0.5 rounded-full ${STATUS_COLOR[/** @type {keyof typeof STATUS_COLOR} */ (booking.status)] || 'bg-gray-800 text-gray-300'}`}>{String(booking.status || 'unknown').replace('_', ' ')}</span>
      </div>
      <div className="flex items-center justify-between">
        <p className="text-gray-400 text-xs">{booking.check_in} → {booking.check_out}</p>
        <span className={`text-xs px-2 py-0.5 rounded-full ${PAY_COLOR[/** @type {keyof typeof PAY_COLOR} */ (booking.payment_status)] || 'bg-gray-800 text-gray-300'}`}>{booking.payment_status || 'unknown'}</span>
      </div>
      <p className="text-gray-500 text-xs mt-1">P {(Number(booking.total_amount || 0) + Number(booking.charges_total || 0)).toLocaleString()}</p>
    </button>
  )
}

export default function Bookings() {
  const { user: routeUser } = useAuth()
  /** AppShell's authenticated route guard establishes a non-null session here; the source view remains nullable and this assertion does not validate its contents. @type {NonNullable<typeof routeUser>} */
  const user = /** @type {NonNullable<typeof routeUser>} */ (routeUser)
  const [searchParams, setSearchParams] = useSearchParams()
  const [bookings, setBookings] = useState(/** @type {BookingExpectedView[]} */ ([]))
  const [rooms, setRooms] = useState(/** @type {BookingRoomExpectedView[]} */ ([]))
  const [view, setView] = useState(/** @type {BookingViewMode} */ ('list'))
  const [tab, setTab] = useState(/** @type {BookingFilter} */ (normalizeFilter(searchParams.get('filter'))))
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [lastUpdated, setLastUpdated] = useState(/** @type {string|null} */ (null))
  const [selected, setSelected] = useState(/** @type {BookingExpectedView|null} */ (null))
  const today = new Date().toISOString().slice(0, 10)
  const tomorrow = addDaysKey(today, 1)
  const filterParam = searchParams.get('filter')
  const viewParam = searchParams.get('view')
  const tab = normalizeFilter(filterParam)
  const view = viewParam === 'calendar' || viewParam === 'list'
    ? viewParam
    : FILTERS.some(([id]) => id === filterParam) ? 'list' : 'calendar'
  const viewError = loadError || (view === 'calendar' ? roomError : '')
  const lastUpdated = view === 'calendar'
    ? updatedAt.bookings && updatedAt.rooms && [updatedAt.bookings, updatedAt.rooms].sort()[0]
    : updatedAt.bookings

  const load = useCallback(async (forceFresh = false) => {
    const version = ++requestVersion.current
    setLoading(true)
    setLoadError('')
    try {
      const [bookingRows, roomRows] = await Promise.all([
        listBookings((/** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user)).lodge_id).catch(() => []),
        listRooms((/** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user)).lodge_id).catch(() => [])
      ])
      // API cache payloads remain unvalidated; these are expected consumer
      // views over the existing list rows, with no additional filtering.
      setBookings(/** @type {BookingExpectedView[]} */ (bookingRows || []))
      setRooms((/** @type {BookingRoomExpectedView[]} */ (roomRows || [])).map((room) => ({ id: room.id, room_number: room.room_number })))
      const cacheTimes = [
        (/** @type {{updatedAt?: string|null}|null|undefined} */ (readCacheEntry((/** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user)).lodge_id, 'bookings', null)))?.updatedAt,
        (/** @type {{updatedAt?: string|null}|null|undefined} */ (readCacheEntry((/** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user)).lodge_id, 'rooms', null)))?.updatedAt
      ].filter(Boolean).sort()
      setLastUpdated(cacheTimes.at(-1) || null)
    } catch (error) {
      setLoadError((/** @type {{message?: string}|null|undefined} */ (error))?.message || 'Bookings could not load.')
    }
    if (roomResult.status === 'fulfilled' && Array.isArray(roomResult.value)) {
      setRooms(/** @type {BookingRoomExpectedView[]} */ (roomResult.value))
    } else {
      setRoomError('Calendar rooms could not load. Refresh or open List to see bookings.')
    }
    setUpdatedAt({
      bookings: (/** @type {{updatedAt?: string|null}|null} */ (readCacheEntry(user.lodge_id, 'bookings', null)))?.updatedAt || null,
      rooms: (/** @type {{updatedAt?: string|null}|null} */ (readCacheEntry(user.lodge_id, 'rooms', null)))?.updatedAt || null
    })
    setLoading(false)
  }, [(/** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user)).lodge_id])

  useEffect(() => {
    load()
    return () => { requestVersion.current += 1 }
  }, [load])

  const filterCounts = /** @type {Record<string, number>} */ (useMemo(() => Object.fromEntries(
    FILTERS.map(([id]) => [id, bookings.filter((booking) => matchesFilter(booking, id, today)).length])
  ), [bookings, today]))

  const filtered = useMemo(() => bookings.filter((booking) =>
    matchesGuest(booking, search) && matchesFilter(booking, tab, today)
  ), [bookings, search, tab, today])

  const groupedBookings = /** @type {BookingGroupExpectedView[]} */ (useMemo(() => {
    const groups = /** @type {Map<string, BookingExpectedView[]>} */ (new Map())
    filtered.forEach((booking) => {
      const group = getBookingGroup(booking, today, tomorrow)
      if (!groups.has(group)) groups.set(group, []);
      /** @type {BookingExpectedView[]} */ (groups.get(group)).push(booking)
    })
    return [...groups.entries()]
      .sort(([left], [right]) => GROUP_ORDER.indexOf(left) - GROUP_ORDER.indexOf(right))
      .map(([label, rows]) => ({
        label,
        rows: [...rows].sort((left, right) => String(left.check_in || '').localeCompare(String(right.check_in || '')))
      }))
  }, [filtered, today, tomorrow]))

  const activeFilterLabel = FILTERS.find(([id]) => id === tab)?.[1] || 'Today'

  /** @param {BookingFilter} id */
  function changeFilter(id) {
    const next = new URLSearchParams(searchParams)
    next.set('view', 'list')
    if (id === 'today') next.delete('filter')
    else next.set('filter', id)
    setSearchParams(next, { replace: true })
  }

  /** @param {'list'|'calendar'} nextView */
  function changeView(nextView) {
    const next = new URLSearchParams(searchParams)
    next.set('view', nextView)
    setSearchParams(next, { replace: true })
  }

  return (
    <div className="flex flex-col min-h-screen bg-gray-950 pb-24">
      <div className="bg-gray-900 px-4 pt-12 pb-4">
        <div className="flex items-center justify-between mb-3">
          <h1 className="text-lg font-bold text-white">Bookings</h1>
          <button type="button" aria-label="Refresh bookings" disabled={loading} onClick={() => load(true)} className="p-2 text-gray-400 hover:text-white disabled:opacity-50">
            <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>

        <div className="mb-3 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div role="group" aria-label="Booking view" className="flex w-fit shrink-0 rounded-xl bg-gray-800 p-0.5">
            <button type="button" aria-pressed={view === 'calendar'} onClick={() => changeView('calendar')} className={`rounded-lg px-4 py-2 text-xs font-medium transition-colors ${view === 'calendar' ? 'bg-gray-700 text-white' : 'text-gray-400 hover:text-white'}`}>Calendar</button>
            <button type="button" aria-pressed={view === 'list'} onClick={() => changeView('list')} className={`rounded-lg px-4 py-2 text-xs font-medium transition-colors ${view === 'list' ? 'bg-gray-700 text-white' : 'text-gray-400 hover:text-white'}`}>List</button>
          </div>
          {view === 'list' && (
            <div className="flex max-w-full gap-2 overflow-x-auto pb-1">
              {FILTERS.map(([id, label]) => (
                <button type="button" key={id} aria-pressed={tab === id} onClick={() => changeFilter(id)} className={`shrink-0 px-3 py-1.5 rounded-xl text-xs font-medium transition-colors ${tab === id ? 'bg-green-700 text-white' : 'bg-gray-800 text-gray-400'}`}>
                  {label}
                  {!loading && !loadError && <span className="ml-1 opacity-70">{filterCounts[id] || 0}</span>}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="relative">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" />
          <input type="search" aria-label="Search guest name" className="w-full bg-gray-800 border border-gray-700 rounded-xl pl-9 pr-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-green-500" placeholder="Search guest name…" value={search} onChange={(event) => setSearch(event.target.value)} />
          {search.trim() && <div className="mt-2 flex gap-3 text-xs text-emerald-300">
            <button type="button" onClick={() => setSearch('')}>Clear search</button>
            {view === 'calendar' && <button type="button" onClick={() => changeFilter('all')}>Search all bookings</button>}
          </div>}
        </div>

        <div className="mt-2 flex items-center justify-between gap-3">
          <DataFreshness updatedAt={viewError ? null : lastUpdated} loading={loading} error={viewError} />
          {view === 'list' && !loading && !loadError && <p className="shrink-0 text-[11px] text-gray-500">{activeFilterLabel}: {filtered.length}</p>}
        </div>
      </div>

      {view === 'calendar' && !loading && !viewError ? (
        <div className="flex-1 py-3 space-y-3 overflow-y-auto">
          <CalendarView bookings={bookings} rooms={rooms} search={search} today={today} weekStart={weekStart} onChangeWeek={(date) => {
            if (date > '9999-12-24') return
            const next = new URLSearchParams(searchParams)
            if (date === today) next.delete('week')
            else next.set('week', date)
            setSearchParams(next, { replace: true })
          }} onSelectBooking={setSelected} />
          <div className="px-4">
            <MobileBoundaryNotice compact>
              View booking detail and send requests on mobile. Front desk confirms bookings, payments, refunds, and room moves on desktop.
            </MobileBoundaryNotice>
          </div>
        </div>
      ) : (
        <div className="flex-1 px-4 py-3 space-y-2 overflow-y-auto">
          {loading ? (
            <div className="flex justify-center pt-12"><div className="w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full animate-spin" /></div>
          ) : viewError ? (
            <p role="alert" className="text-red-300 text-sm text-center pt-12">{viewError}</p>
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={CalendarClock}
              title={`No ${activeFilterLabel.toLowerCase()} bookings`}
              message="Try another filter, clear the search, or ask front desk if an expected booking has not reached mobile yet."
              action={
                tab !== 'all'
                  ? <button type="button" onClick={() => changeFilter('all')} className="rounded-xl bg-green-700 px-4 py-2 text-xs font-semibold text-white">Show all bookings</button>
                  : null
              }
            />
          ) : groupedBookings.map((group) => (
            <section key={group.label} className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-gray-500">{group.label}</p>
                <span className="text-[11px] text-gray-500">{group.rows.length}</span>
              </div>
              {group.rows.map((booking) => (
                <BookingRow key={booking.id} booking={booking} onSelectBooking={setSelected} />
              ))}
            </section>
          ))}
          {!loading && !loadError && (
            <MobileBoundaryNotice compact>
              View booking detail and send requests on mobile. Front desk confirms bookings, payments, refunds, and room moves on desktop.
            </MobileBoundaryNotice>
          )}
        </div>
      )}

      {selected && <BookingSheet booking={selected} onClose={() => setSelected(null)} />}
    </div>
  )
}
