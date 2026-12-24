/**
 * Project one already-certified outlet/product day. This reducer cannot certify
 * its own inputs. The caller must obtain checkpoints, complete immutable events,
 * and till acknowledgements from the authoritative service in one snapshot.
 * Missing or contradictory evidence always yields unknown.
 */
export interface StockObservationScope {
  authorityId: string
  authorityEpoch: number
  businessId: string
  outletId: string
  productId: string
  businessDate: string
  calendarRevision: number
  unitId: string
  unitRevision: number
}

export interface ObservedLot {
  id: string
  quantityMicros: bigint
  saleEligible: boolean
  held: boolean
  quarantined: boolean
  /** Exclusive UTC millisecond boundary, resolved by the authority. */
  expiresAt: number | null
}

export interface StockObservationCheckpoint {
  scope: StockObservationScope
  watermark: number
  sourceId: string
  verified: boolean
  at: number
  sequence: number
  onHandMicros: bigint
  lots: ObservedLot[]
}

export interface StockObservationEvent {
  scope: StockObservationScope
  sourceId: string
  sequence: number
  commitSequence: number
  at: number
  kind: 'sale' | 'return' | 'receipt' | 'transfer' | 'hold' | 'expiry' | 'quarantine' | 'count' | 'conversion'
  /** Posted, normalized quantity. Sales are positive, returns negative. */
  depletionMicros: bigint
  changes: Array<{ before: ObservedLot | null; after: ObservedLot | null }>
}

export interface StockObservationDay {
  scope: StockObservationScope
  watermark: number
  start: number
  end: number
  coverage: {
    scope: StockObservationScope
    watermark: number
    sourceId: string
    actualIntervalsVerified: boolean
    allTransitionsRecorded: boolean
    tillsCaughtUp: boolean
    openIntervals: Array<{ start: number; end: number }>
  }
  opening: StockObservationCheckpoint
  events: StockObservationEvent[]
  closing: StockObservationCheckpoint
}

type Interval = { start: number; end: number }
export type StockObservationResult =
  | { status: 'unknown'; reason: string }
  | { status: 'closed' | 'stocked-zero' | 'stocked' | 'stockout'; scope: StockObservationScope;
      watermark: number; depletionMicros: bigint; stockoutIntervals: Interval[]; openMilliseconds: number }

const scopeKeys: Array<keyof StockObservationScope> = [
  'authorityId', 'authorityEpoch', 'businessId', 'outletId', 'productId', 'businessDate',
  'calendarRevision', 'unitId', 'unitRevision'
]
const kinds = new Set(['sale', 'return', 'receipt', 'transfer', 'hold', 'expiry', 'quarantine', 'count', 'conversion'])
const safeInt = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
const id = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(value)
const scopeValid = (scope: StockObservationScope): boolean => !!scope &&
  [scope.authorityId, scope.businessId, scope.outletId, scope.productId, scope.unitId].every(id) &&
  [scope.authorityEpoch, scope.calendarRevision, scope.unitRevision].every(n => safeInt(n) && n > 0) &&
  typeof scope.businessDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(scope.businessDate) &&
  !Number.isNaN(Date.parse(scope.businessDate)) && new Date(scope.businessDate).toISOString().slice(0, 10) === scope.businessDate
const sameScope = (a: StockObservationScope, b: StockObservationScope): boolean =>
  scopeValid(a) && scopeValid(b) && scopeKeys.every(key => a[key] === b[key])
const lotValid = (lot: ObservedLot): boolean => !!lot && id(lot.id) && typeof lot.quantityMicros === 'bigint' &&
  lot.quantityMicros >= 0n && typeof lot.saleEligible === 'boolean' && typeof lot.held === 'boolean' &&
  typeof lot.quarantined === 'boolean' && (lot.expiresAt === null || safeInt(lot.expiresAt))
const sameLot = (a: ObservedLot, b: ObservedLot): boolean => a.id === b.id &&
  a.quantityMicros === b.quantityMicros && a.saleEligible === b.saleEligible && a.held === b.held &&
  a.quarantined === b.quarantined && a.expiresAt === b.expiresAt
const sameLotPolicy = (a: ObservedLot, b: ObservedLot): boolean => a.id === b.id &&
  a.saleEligible === b.saleEligible && a.held === b.held && a.quarantined === b.quarantined && a.expiresAt === b.expiresAt
const total = (lots: Map<string, ObservedLot>): bigint => [...lots.values()].reduce((n, lot) => n + lot.quantityMicros, 0n)

function checkpointLots(checkpoint: StockObservationCheckpoint, day: StockObservationDay, at: number): Map<string, ObservedLot> | null {
  if (!checkpoint || !sameScope(checkpoint.scope, day.scope) || checkpoint.watermark !== day.watermark ||
      checkpoint.verified !== true || !id(checkpoint.sourceId) || checkpoint.at !== at || !safeInt(checkpoint.sequence) ||
      typeof checkpoint.onHandMicros !== 'bigint' || checkpoint.onHandMicros < 0n ||
      !Array.isArray(checkpoint.lots) || checkpoint.lots.length > 2048) return null
  const lots = new Map<string, ObservedLot>()
  for (const lot of checkpoint.lots) {
    if (!lotValid(lot) || lots.has(lot.id)) return null
    lots.set(lot.id, { ...lot })
  }
  return total(lots) === checkpoint.onHandMicros ? lots : null
}

// Between events a lot can only become unusable through its fixed expiry.
// Held and quarantined quantities are excluded once, even when flags overlap.
function stockoutStart(lots: Map<string, ObservedLot>, start: number, end: number): number {
  let lastExpiry = start
  for (const lot of lots.values()) {
    if (!lot.saleEligible || lot.held || lot.quarantined || lot.quantityMicros === 0n) continue
    if (lot.expiresAt === null) return end
    lastExpiry = Math.max(lastExpiry, lot.expiresAt)
  }
  return Math.min(lastExpiry, end)
}

export function projectStockObservationDay(day: StockObservationDay): StockObservationResult {
  const unknown = (reason: string): StockObservationResult => ({ status: 'unknown', reason })
  try {
    if (!day || !scopeValid(day.scope) || !safeInt(day.watermark) || !safeInt(day.start) ||
        !safeInt(day.end) || day.end <= day.start || day.end - day.start > 27 * 3600000) return unknown('invalid-day')
    const coverage = day.coverage
    if (!coverage || !sameScope(coverage.scope, day.scope) || coverage.watermark !== day.watermark ||
        !id(coverage.sourceId) || coverage.actualIntervalsVerified !== true || coverage.allTransitionsRecorded !== true ||
        coverage.tillsCaughtUp !== true) return unknown('incomplete-coverage')
    const intervals = coverage.openIntervals
    if (!Array.isArray(intervals) || intervals.length > 64) return unknown('invalid-open-intervals')
    let intervalEnd = day.start, openMilliseconds = 0
    for (const interval of intervals) {
      if (!interval || !safeInt(interval.start) || !safeInt(interval.end) || interval.start < intervalEnd ||
          interval.end <= interval.start || interval.end > day.end) return unknown('invalid-open-intervals')
      intervalEnd = interval.end
      openMilliseconds += interval.end - interval.start
    }
    const lots = checkpointLots(day.opening, day, day.start), closing = checkpointLots(day.closing, day, day.end)
    if (!lots || !closing || day.closing.sequence < day.opening.sequence ||
        new Set([day.opening.sourceId, day.closing.sourceId, coverage.sourceId]).size !== 3) return unknown('invalid-checkpoints')
    if (!Array.isArray(day.events) || day.events.length > 4096 ||
        day.closing.sequence - day.opening.sequence !== day.events.length) return unknown('event-gap')
    const seen = new Set([day.opening.sourceId, day.closing.sourceId, coverage.sourceId])
    const stockoutIntervals: Interval[] = []
    const recordStockout = (start: number, end: number) => {
      if (start >= end) return
      const zeroAt = stockoutStart(lots, start, end)
      for (const open of intervals) {
        const a = Math.max(zeroAt, open.start), b = Math.min(end, open.end)
        if (a >= b) continue
        const previous = stockoutIntervals.at(-1)
        if (previous && previous.end === a) previous.end = b
        else stockoutIntervals.push({ start: a, end: b })
      }
    }
    let at = day.start, sequence = day.opening.sequence, commitSequence = 0, depletionMicros = 0n
    for (const event of day.events) {
      if (!event || !sameScope(event.scope, day.scope) || !id(event.sourceId) || seen.has(event.sourceId) ||
          !safeInt(event.sequence) || event.sequence !== sequence + 1 || !safeInt(event.commitSequence) || event.commitSequence === 0 ||
          event.commitSequence < commitSequence || event.commitSequence > day.watermark || !safeInt(event.at) ||
          event.at < at || event.at >= day.end || !kinds.has(event.kind) || typeof event.depletionMicros !== 'bigint' ||
          !Array.isArray(event.changes) || event.changes.length > 64) return unknown('invalid-event')
      if ((event.kind === 'sale' && (event.depletionMicros <= 0n || !intervals.some(i => i.start <= event.at && event.at < i.end))) ||
          (event.kind === 'return' && event.depletionMicros > 0n) ||
          (event.kind !== 'sale' && event.kind !== 'return' && event.depletionMicros !== 0n)) return unknown('invalid-depletion')
      recordStockout(at, event.at)
      const changed = new Set<string>()
      let delta = 0n
      for (const change of event.changes) {
        if (!change || (!change.before && !change.after) || (change.before && !lotValid(change.before)) ||
            (change.after && !lotValid(change.after))) return unknown('invalid-lot-change')
        const lotId = (change.before ?? change.after)!.id
        if (changed.has(lotId) || (change.before && change.after && change.before.id !== change.after.id)) return unknown('invalid-lot-change')
        const current = lots.get(lotId)
        if (change.before ? !current || !sameLot(current, change.before) : !!current) return unknown('lot-history-gap')
        if (event.kind === 'sale' && (!change.before || !change.before.saleEligible || change.before.held ||
            change.before.quarantined || (change.before.expiresAt !== null && change.before.expiresAt <= event.at) ||
            (change.after && (!sameLotPolicy(change.before, change.after) || change.after.quantityMicros > change.before.quantityMicros))))
          return unknown('ineligible-sale-lot')
        if (['hold', 'expiry', 'quarantine'].includes(event.kind) &&
            (!change.before || !change.after || change.before.quantityMicros !== change.after.quantityMicros))
          return unknown('policy-change-quantity-mismatch')
        changed.add(lotId)
        delta += (change.after?.quantityMicros ?? 0n) - (change.before?.quantityMicros ?? 0n)
        if (change.after) lots.set(lotId, { ...change.after })
        else lots.delete(lotId)
      }
      if ((event.kind === 'sale' && delta !== -event.depletionMicros) ||
          (event.kind === 'return' && (delta < 0n || delta > -event.depletionMicros))) return unknown('depletion-mismatch')
      if (lots.size > 2048) return unknown('too-many-lots')
      depletionMicros += event.depletionMicros
      seen.add(event.sourceId)
      at = event.at; sequence = event.sequence; commitSequence = event.commitSequence
    }
    recordStockout(at, day.end)
    if (sequence !== day.closing.sequence || lots.size !== closing.size || total(lots) !== day.closing.onHandMicros ||
        [...lots].some(([key, value]) => !closing.has(key) || !sameLot(value, closing.get(key)!))) return unknown('closing-mismatch')
    const status = openMilliseconds === 0 ? 'closed' : stockoutIntervals.length ? 'stockout' :
      depletionMicros === 0n ? 'stocked-zero' : 'stocked'
    return { status, scope: { ...day.scope }, watermark: day.watermark, depletionMicros, stockoutIntervals, openMilliseconds }
  } catch {
    return unknown('invalid-evidence')
  }
}
