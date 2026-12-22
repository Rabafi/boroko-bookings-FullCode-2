// @ts-check
/**
 * Return the current Command Central operator scope, or null when signed out.
 * @param {{id?:string|null,lodge_id?:string|null,role?:string|null,isMasterAdmin?:boolean,capability_overrides?:Record<string,unknown>}|null|undefined} user
 * @param {{status?:string,generation?:number|string}|null|undefined} runtime
 */
export function commandCentralOperatorScope(user, runtime) {
  if (!user?.id || (runtime && !['authenticated', 'offline_trusted'].includes(runtime.status || ''))) return null
  const overrides = Object.entries(user.capability_overrides || {}).sort(([a], [b]) => a.localeCompare(b))
  return JSON.stringify([user.id, user.lodge_id || null, user.role || null,
    user.isMasterAdmin === true, overrides, runtime?.generation ?? null, runtime?.status ?? null])
}
