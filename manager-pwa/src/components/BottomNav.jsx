import { NavLink, useLocation } from 'react-router'
import { useAuth } from '../contexts/AuthContext'
import { getPwaNavItems, getPwaShellConfig } from '../lib/productShell'

export default function BottomNav({ alertCount = 0, inboxUnreadCount = 0, inboxEnabled = true }) {
  const { user } = useAuth()
  const location = useLocation()
  const shell = getPwaShellConfig(user?.product_family)
  const navItems = getPwaNavItems(user?.product_family, { inboxEnabled })

  const secondaryRoutes = new Set([
    '/more',
    '/alerts',
    '/performance',
    '/reports',
    '/quotations',
    '/invoices',
    '/expenses',
    '/audit',
    '/guests',
    '/staff',
    '/conference',
    '/day-use',
    '/inventory',
    '/pos',
    '/restaurant-owner',
    '/rooms',
    '/bookings', '/folios', '/calendar', '/roomgrid', '/housekeeping', '/maintenance',
    '/restaurant/service', '/restaurant/cash-close', '/checkin-workflow', '/night-audit-enterprise',
    '/restaurant/floor', '/restaurant/kitchen-workspace', '/restaurant/menu-production', '/prepayments', '/hotel-revenue', '/supplies'
  ])

  // Primary destinations for the active product should not force Menu active state.
  const primarySet = new Set(shell.primaryRoutes || [])
  const menuSecondary = [...secondaryRoutes].filter((route) => !primarySet.has(route) || route === '/more')

  return (
    <nav
      className={`pwa-bottom-nav fixed bottom-0 left-0 right-0 z-40 mx-auto grid max-w-xl items-center border-t border-white/10 bg-gray-900/92 px-1 ${
        navItems.length === 6 ? 'grid-cols-6' : 'grid-cols-5'
      }`}
      style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 8px)' }}
      aria-label="Manager navigation"
    >
      {navItems.map(({ to, label, icon: Icon, end }) => {
        const menuActive = to === '/more' && menuSecondary.includes(location.pathname)
        return (
          <NavLink
            key={to}
            to={to}
            end={end}
            aria-label={label === 'Menu' ? 'Open more pages' : label}
            className={({ isActive }) => {
              const active = isActive || menuActive
              return `relative flex min-w-0 flex-col items-center gap-1 rounded-2xl px-1 py-2 transition-all ${
                active
                  ? `${shell.accentBg} ${shell.accentText} ring-1 ${shell.accentRing} shadow-[0_10px_30px_rgba(34,197,94,0.08)]`
                  : 'text-gray-500 hover:bg-white/5 hover:text-gray-300'
              }`
            }}
          >
            <div className="relative">
              <Icon size={21} />
              {label === 'Inbox' && inboxUnreadCount > 0 && (
                <span className="absolute -top-1 -right-1 bg-red-500 text-white text-[10px] font-bold w-4 h-4 rounded-full flex items-center justify-center">
                  {inboxUnreadCount > 9 ? '9+' : inboxUnreadCount}
                </span>
              )}
              {label === 'Alerts' && alertCount > 0 && (
                <span className="absolute -top-1 -right-1 bg-red-500 text-white text-[10px] font-bold w-4 h-4 rounded-full flex items-center justify-center">
                  {alertCount > 9 ? '9+' : alertCount}
                </span>
              )}
            </div>
            <span className="max-w-full truncate text-[9px] font-medium min-[380px]:text-[10px]">{label}</span>
          </NavLink>
        )
      })}
    </nav>
  )
}
