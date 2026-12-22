// @ts-check
import { commandCentralOperatorScope } from './operatorScope.js'
/**
 * Client detail and evidence belong to both the selected lodge and the
 * current operator session. A revoked or absent session has no readable scope.
 * @param {string|null|undefined} lodgeId
 * @param {{id?:string|null,lodge_id?:string|null,role?:string|null,isMasterAdmin?:boolean}|null|undefined} user
 * @param {{status?:string,generation?:number|string}|null|undefined} runtime
 */
export function client360Scope(lodgeId, user, runtime) {
  const operator = commandCentralOperatorScope(user, runtime)
  return lodgeId && operator ? JSON.stringify([lodgeId, operator]) : null
}
