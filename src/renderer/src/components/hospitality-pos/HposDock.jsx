/* Compatibility export for older route tests. HposLayout owns the live rail. */
import { useMemo } from 'react'
import { getHposDockItems, getHposMoreItems } from '../../../../shared/barModeProfile'
import { canAccessCapability } from '../../../../shared/accessControl'
import { isBarOnlyMode } from '../../../../shared/propertyTypes'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { HPOS_LOCAL_RECOVERY_ROUTE, withLocalBarRecoveryItems } from './bar-local/hposRecoveryRoutes.js'

export default function HposDock({ currentPath = '', onNavigate = () => {} }) {
  const { settings } = useSettings()
  const { user } = useAuth()
  const access = useAccess()
  const barOnly = isBarOnlyMode(settings)
  const localAuthority = settings?.authority_mode === 'bar_local' || user?.localAuthority === true
  const items = useMemo(() => withLocalBarRecoveryItems(
    [...getHposDockItems(barOnly), ...getHposMoreItems(barOnly)], localAuthority
  ).filter(item => !localAuthority || item.route !== HPOS_LOCAL_RECOVERY_ROUTE || canAccessCapability(access, 'backup.manage')),
  [access, barOnly, localAuthority])
  return <nav className="hpos-compat-dock" aria-label="Restaurant & Bar POS tools">{items.map(item => <button key={`${item.route}-${item.label}`} type="button" className={currentPath === item.route ? 'is-active' : ''} onClick={() => onNavigate(item.route)}>{item.label}</button>)}</nav>
}
