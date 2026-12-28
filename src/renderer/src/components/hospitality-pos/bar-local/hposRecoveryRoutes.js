// The local Bar owns its backup and recovery controls in System Health.
// Cloud workspaces retain their existing data-management destination.
export const HPOS_LOCAL_RECOVERY_ROUTE = '/hpos/system-health?tab=recovery'

export function withLocalBarRecoveryItems(items, localAuthority) {
  if (!localAuthority) return items
  return items.map(item => item.route === '/data-management'
    ? { ...item, route: HPOS_LOCAL_RECOVERY_ROUTE, label: 'Backups & recovery', capability: 'backup.manage' }
    : item)
}
