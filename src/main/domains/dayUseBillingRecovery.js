// @ts-check
// Device-local recovery envelope; the server receipt is the billing authority.
import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import { state } from '../state.js'
import { writeCache } from './cacheStore.js'
import { readFailedSyncQueue, readSyncQueue } from './syncStore.js'
import { removeDayUseChargeMarker } from './dayUseChargeMarkers.js'

const CACHE = 'day-use-billing-recovery'

/** A corrupt journal is never treated as an empty one. @param {string|null|undefined} directory */
export function readStrictRecoveryJournal(directory) {
  if (!directory) throw new Error('The recovery journal is unavailable. Keep the original charge pending.')
  const main=path.join(directory,`${CACHE}.json`)
  const temporary=`${main}.tmp`
  try {
    let source=temporary
    let raw
    try { raw=fs.readFileSync(temporary,'utf8') }
    catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code!=='ENOENT') throw error
      source=main
      try { raw=fs.readFileSync(main,'utf8') }
      catch (inner) {
        if (/** @type {NodeJS.ErrnoException} */ (inner).code==='ENOENT') return []
        throw inner
      }
    }
    const rows=JSON.parse(raw)
    if (!Array.isArray(rows)) throw new Error('Invalid journal format')
    if (source===temporary) fs.renameSync(temporary,main)
    return rows
  } catch {
    throw new Error('The saved recovery journal could not be read. Keep the original charge pending and contact support.')
  }
}

/** @param {unknown} value @returns {Record<string, any>} */
function object(value) { return value && typeof value === 'object' ? /** @type {Record<string, any>} */ (value) : {} }

/**
 * Use the same persisted operation after a timeout or restart. The server
 * serializes this resolution with the original booking charge and verifies
 * whether a charge was posted/voided; an operator checkbox is not authority.
 * @param {{state: any, readCache: Function, writeCache: Function, readQueue: Function,
 *   readFailedQueue: Function, removeMarker: Function, newId: () => string}} deps
 */
export function createDayUseBillingRecovery(deps) {
  const readIntents = () => {
    const rows = deps.readCache(CACHE)
    if (!Array.isArray(rows)) throw new Error('The saved recovery journal could not be read. Keep the original charge pending and contact support.')
    return rows.map(object)
  }
  const saveIntents = (/** @type {Record<string, any>[]} */ rows) => deps.writeCache(CACHE, rows, { source:'local', requireDurable:true })
  return async (/** @type {unknown} */ entryValue, /** @type {unknown} */ methodValue) => {
    const entryId=String(entryValue || '').trim()
    const method=String(methodValue || '').trim()
    const lodgeId=String(deps.state.lodgeId || '').trim()
    if (!entryId || !lodgeId || !method || /^charge to booking/i.test(method)) throw new Error('Choose a valid entry and payment method for recovery.')
    if (!deps.state.isOnline || !deps.state.supabase) throw new Error('Connect to the server to verify and resolve this room charge. No payment method was changed.')
    const intents=readIntents()
    let intent=intents.find(row=>row.entryId===entryId && row.lodgeId===lodgeId)
    if (intent && intent.method!==method) throw new Error('A recovery is already in progress with a different payment method. Retry the original recovery first.')
    if (!intent) {
      const queue=[...deps.readQueue(),...deps.readFailedQueue()].map(object)
      const key=`dayuse-charge:${entryId}`
      if (queue.some(item => object(item.data).p_idempotency_key===key ||
        (['add_pool_day_use','update_pool_day_use'].includes(item.table) && String(object(object(item.data).payload).id || '')===entryId) ||
        (item.table==='delete_pool_day_use' && String(object(item.data).p_id || item.id || '')===entryId))) {
        throw new Error('This entry has work waiting in Sync. Review or retry the original operation there before resolving its charge.')
      }
      const { data: row, error }=await deps.state.supabase.from('pool_day_use')
        .select('id,lodge_id,updated_at').eq('lodge_id',lodgeId).eq('id',entryId).maybeSingle()
      if (error || !row?.updated_at) throw new Error('Could not verify the current Day Use entry. Refresh and try again; no payment method was changed.')
      // Another recovery can have persisted while the read was in flight.
      // Re-read before the synchronous durable write so parallel recoveries
      // cannot overwrite each other's envelopes.
      const latest=readIntents()
      intent=latest.find(saved=>saved.entryId===entryId && saved.lodgeId===lodgeId)
      if (intent && intent.method!==method) throw new Error('A recovery is already in progress with a different payment method. Retry the original recovery first.')
      if (!intent) {
        intent={ entryId, lodgeId, method, expectedUpdatedAt:String(row.updated_at), operationKey:`dayuse-recovery:${deps.newId()}` }
        // No RPC may be sent until the whole envelope has been durably recorded.
        saveIntents([...latest,intent])
      }
    }
    const { data, error }=await deps.state.supabase.rpc('resolve_day_use_booking_charge',{
      p_lodge_id:intent.lodgeId,p_entry_id:intent.entryId,p_payment_method:intent.method,
      p_expected_updated_at:intent.expectedUpdatedAt,p_operation_key:intent.operationKey
    })
    if (error || !data || data.success!==true) {
      throw new Error(String(error?.message || data?.error || 'The server did not confirm recovery. Retry the saved operation.'))
    }
    // If either local cleanup fails, retain the exact journal for safe replay.
    deps.removeMarker(entryId)
    saveIntents(readIntents().filter(row=>!(row.entryId===entryId && row.lodgeId===lodgeId)))
    return { success:true, resolution:data.resolution, idempotent:data.idempotent===true }
  }
}

export const resolveDayUseBookingCharge = createDayUseBillingRecovery({
  state,readCache:() => readStrictRecoveryJournal(state.cacheDir),writeCache,readQueue:readSyncQueue,readFailedQueue:readFailedSyncQueue,
  removeMarker:removeDayUseChargeMarker,newId:randomUUID
})

/** Read the server receipt; never infer a charge from this device's marker. @param {unknown} entryValue */
export async function getDayUseBillingStatus(entryValue) {
  const entryId=String(entryValue || '').trim()
  if (!entryId || !state.lodgeId) throw new Error('A Day Use entry is required.')
  if (!state.isOnline || !state.supabase) throw new Error('Connect to the server to check this charge.')
  const {data,error}=await state.supabase.rpc('get_day_use_billing_status',{p_lodge_id:state.lodgeId,p_entry_id:entryId})
  if (error || !data || data.success!==true) throw new Error(String(error?.message || data?.error || 'The charge could not be checked.'))
  if (data.state==='standalone' && data.resolution && data.resolution_operation_key) {
    const journal=readStrictRecoveryJournal(state.cacheDir).map(object)
    const own=journal.find(row=>row.entryId===entryId && row.lodgeId===state.lodgeId && row.operationKey===data.resolution_operation_key)
    removeDayUseChargeMarker(entryId)
    if (own) writeCache(CACHE,journal.filter(row=>row!==own),{source:'local',requireDurable:true})
  }
  return data
}
