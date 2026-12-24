import { createHash } from 'node:crypto'

/** Internal preparation of database-captured evidence. This does not certify a
 * trading day, accept client assertions, or produce a forecast. A separate
 * authority-owned interval and current till-tail protocol is still required.
 */
export interface ObservationScope {
  authority_id: string
  authority_epoch: number
  business_id: string
  outlet_id: string
  product_id: string
  business_date: string
  calendar_revision: number
  unit_revision: number
  unit_id: string
}

type Row = Record<string, unknown>
type Lot = { id: string; quantity: bigint; eligible: boolean; source: string; expires: string | null; conversion: number | null }
type Boundary = { id: string; number: number; kind: 'open' | 'close'; at: bigint; cursor: bigint; balance: bigint; lots: Map<string, Lot> }
type Event = { id: string; sequence: bigint; transaction: string; at: bigint; kind: 'lot' | 'balance' | 'movement';
  rowId: string | null; before: Lot | bigint | null; after: Lot | bigint | null; delta: bigint; reason: string | null }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SOURCES = new Set(['legacy_unallocated', 'stock.receive', 'purchase.receive', 'stock.transfer.in',
  'stocktake_surplus', 'sale.return.restock', 'sale_return_quarantine', 'other_positive'])
// Unsupported reasons are withheld until their authoritative semantics are reviewed.
const MOVEMENTS = new Set(['sale.depletion', 'sale.recipe.depletion', 'sale.return.restock', 'stock.receive',
  'purchase.receive', 'stock.transfer', 'stock.transfer.in', 'stock.waste', 'stock.stocktake'])
const SALES = new Set(['sale.depletion', 'sale.recipe.depletion'])
class Incomplete extends Error {}
function requireValue(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Incomplete(reason)
}
function row(value: unknown): Row {
  requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), 'invalid-row')
  return value as Row
}
function uuid(value: unknown): string {
  requireValue(typeof value === 'string' && UUID.test(value), 'invalid-identity')
  return value.toLowerCase()
}
function integer(value: unknown): number {
  requireValue(typeof value === 'number' && Number.isSafeInteger(value) && value > 0, 'invalid-revision')
  return value
}
function cursor(value: unknown): bigint {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  requireValue(typeof text === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(text), 'invalid-cursor')
  return BigInt(text)
}
function quantity(value: unknown): bigint {
  requireValue(typeof value === 'string' && /^-?(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?$/.test(value), 'invalid-quantity')
  const negative = value.startsWith('-'), [whole, fraction = ''] = value.replace(/^-/, '').split('.')
  const result = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'))
  return negative ? -result : result
}
function date(value: unknown): string {
  requireValue(typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value, 'invalid-date')
  return value
}
// PostgreSQL JSON timestamps can carry six fractional digits. Preserve them
// for ordering instead of truncating two distinct transitions to one ms.
function instant(value: unknown): bigint {
  requireValue(typeof value === 'string', 'invalid-time')
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d:\d\d)$/.exec(value)
  requireValue(match, 'invalid-time')
  date(match[1].slice(0, 10))
  requireValue(Number(match[1].slice(11, 13)) < 24 && Number(match[1].slice(14, 16)) < 60
    && Number(match[1].slice(17, 19)) < 60, 'invalid-time')
  const ms = Date.parse(`${match[1]}${match[3]}`)
  requireValue(Number.isFinite(ms), 'invalid-time')
  return BigInt(ms) * 1000n + BigInt((match[2] ?? '').padEnd(6, '0'))
}
function lot(value: unknown): Lot {
  const r = row(value), id = uuid(r.id), amount = quantity(r.quantity)
  requireValue(amount > 0n && typeof r.sale_eligible === 'boolean' && typeof r.source_kind === 'string'
    && SOURCES.has(r.source_kind), 'invalid-lot')
  const expires = r.expires_on === null ? null : date(r.expires_on)
  const conversion = r.conversion_version === null ? null : integer(r.conversion_version)
  return { id, quantity: amount, eligible: r.sale_eligible, source: r.source_kind, expires, conversion }
}
function lots(value: unknown): Map<string, Lot> {
  const entries = row(value), keys = Object.keys(entries)
  requireValue(keys.length <= 2048, 'too-many-lots')
  const result = new Map<string, Lot>()
  for (const key of keys) {
    const item = lot(entries[key])
    requireValue(uuid(key) === item.id && !result.has(item.id), 'invalid-lot')
    result.set(item.id, item)
  }
  return result
}
function sameLot(a: Lot | undefined, b: Lot | null): boolean {
  return !a || !b ? !a && !b : a.id === b.id && a.quantity === b.quantity && a.eligible === b.eligible
    && a.source === b.source && a.expires === b.expires && a.conversion === b.conversion
}
function total(items: Map<string, Lot>): bigint { return [...items.values()].reduce((n, l) => n + l.quantity, 0n) }
// Stable JSON for a future authority-owned attestation. PostgreSQL JSON object
// key ordering can differ between readers. Reject non-JSON values and bounds
// instead of silently dropping fields from the digest.
function canonical(value: unknown, depth = 0): string {
  requireValue(depth <= 16, 'invalid-json')
  if (value === null || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'string') {
    requireValue(value.length <= 16384, 'invalid-json')
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    requireValue(Number.isSafeInteger(value), 'invalid-json')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    requireValue(value.length <= 4096, 'invalid-json')
    return `[${value.map(item => canonical(item, depth + 1)).join(',')}]`
  }
  requireValue(typeof value === 'object' && value !== null
    && [Object.prototype, null].includes(Object.getPrototypeOf(value)), 'invalid-json')
  const record = value as Row, keys = Object.keys(record).sort()
  requireValue(keys.length <= 2048, 'invalid-json')
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonical(record[key], depth + 1)}`).join(',')}}`
}
function scopeMatches(r: Row, scope: ObservationScope): void {
  for (const key of ['business_id', 'outlet_id', 'product_id'] as const) {
    requireValue(uuid(r[key]) === uuid(scope[key]), 'scope-mismatch')
  }
}
function boundary(value: unknown, scope: ObservationScope): Boundary {
  const r = row(value)
  scopeMatches(r, scope)
  requireValue(uuid(r.authority_id) === uuid(scope.authority_id) && cursor(r.authority_epoch) === cursor(scope.authority_epoch)
    && integer(r.unit_revision) === scope.unit_revision && integer(r.calendar_revision) === scope.calendar_revision
    && date(r.business_date) === date(scope.business_date), 'scope-mismatch')
  requireValue(r.kind === 'open' || r.kind === 'close', 'invalid-boundary')
  const b: Boundary = { id: uuid(r.id), number: integer(r.interval_number), kind: r.kind, at: instant(r.recorded_at),
    cursor: cursor(r.event_cursor), balance: quantity(r.balance), lots: lots(r.lots) }
  requireValue(b.balance >= 0n && total(b.lots) === b.balance, 'boundary-balance-mismatch')
  return b
}
function event(value: unknown, scope: ObservationScope): Event {
  const r = row(value)
  scopeMatches(r, scope)
  requireValue(integer(r.unit_revision) === scope.unit_revision, 'unit-changed')
  requireValue(r.kind === 'lot' || r.kind === 'balance' || r.kind === 'movement', 'invalid-event')
  const e: Event = { id: uuid(r.source_id), sequence: cursor(r.sequence), transaction: String(cursor(r.transaction_id)),
    at: instant(r.recorded_at), kind: r.kind, rowId: r.source_row_id === null ? null : uuid(r.source_row_id),
    before: null, after: null, delta: 0n, reason: null }
  if (e.kind === 'lot') {
    requireValue(e.rowId, 'invalid-lot')
    e.before = r.before_state === null ? null : lot(r.before_state)
    e.after = r.after_state === null ? null : lot(r.after_state)
    requireValue((e.before || e.after) && (!e.before || (e.before as Lot).id === e.rowId)
      && (!e.after || (e.after as Lot).id === e.rowId), 'invalid-lot')
  } else if (e.kind === 'balance') {
    requireValue(e.rowId === null, 'invalid-event')
    e.before = quantity(r.before_state); e.after = quantity(r.after_state)
  } else {
    requireValue(e.rowId && r.business_date === scope.business_date && typeof r.movement_reason === 'string'
      && MOVEMENTS.has(r.movement_reason) && r.before_state === null && r.after_state === null, 'unsupported-movement')
    e.reason = r.movement_reason; e.delta = quantity(r.movement_delta)
    requireValue(e.delta !== 0n, 'invalid-movement')
  }
  return e
}

/** Validate rows supplied by an internal database reader. The returned digest
 * binds the exact supplied rows and scope for a future authority-owned proof.
 * Even a successful replay remains unqualified. No caller-supplied flags can
 * turn it into an attestation or a certified observation.
 */
export function prepareStockObservationCollection(scope: ObservationScope, boundaryRows: unknown, eventRows: unknown):
  { status: 'unknown'; reason: string } | { status: 'requires-authority-evidence'; evidenceSha256: string; boundaryIds: string[]; transactionCount: number } {
  try {
    uuid(scope.authority_id); uuid(scope.business_id); uuid(scope.outlet_id); uuid(scope.product_id); uuid(scope.unit_id)
    integer(scope.authority_epoch); integer(scope.calendar_revision); integer(scope.unit_revision); date(scope.business_date)
    requireValue(Array.isArray(boundaryRows) && boundaryRows.length >= 2 && boundaryRows.length <= 128
      && boundaryRows.length % 2 === 0 && Array.isArray(eventRows) && eventRows.length <= 4096, 'incomplete-rows')
    const boundaries = boundaryRows.map(value => boundary(value, scope))
    const events = eventRows.map(value => event(value, scope))
    requireValue(new Set(boundaries.map(b => b.id)).size === boundaries.length
      && new Set(events.map(e => e.id)).size === events.length, 'duplicate-source')
    for (let i = 0; i < boundaries.length; i++) {
      const b = boundaries[i], previous = boundaries[i - 1]
      requireValue(b.number === Math.floor(i / 2) + 1 && b.kind === (i % 2 === 0 ? 'open' : 'close')
        && (!previous || (b.at > previous.at && b.cursor >= previous.cursor)), 'boundary-order')
    }
    let lastSequence = boundaries[0].cursor, lastTime = boundaries[0].at
    const seenTransactions = new Set<string>(), seenMovements = new Set<string>(), state = new Map(boundaries[0].lots)
    let balance = boundaries[0].balance, index = 0
    for (let bi = 1; bi < boundaries.length; bi++) {
      const end = boundaries[bi]
      while (index < events.length && events[index].sequence <= end.cursor) {
        const transaction = events[index].transaction
        requireValue(!seenTransactions.has(transaction), 'transaction-interleaved')
        seenTransactions.add(transaction)
        let lotDelta = 0n, balanceDelta = 0n, movementDelta = 0n, movements = 0, reason: string | null = null
        const lotChanges: Array<{ before: Lot | null; after: Lot | null }> = []
        while (index < events.length && events[index].transaction === transaction && events[index].sequence <= end.cursor) {
          const e = events[index++]
          requireValue(e.sequence > lastSequence && e.at >= lastTime && e.at < end.at, 'event-order')
          lastSequence = e.sequence; lastTime = e.at
          if (e.kind === 'lot') {
            const id = e.rowId!, before = e.before as Lot | null, after = e.after as Lot | null
            requireValue(sameLot(state.get(id), before), 'lot-history-gap')
            lotChanges.push({ before, after })
            lotDelta += (after?.quantity ?? 0n) - (before?.quantity ?? 0n)
            if (after) state.set(id, after); else state.delete(id)
          } else if (e.kind === 'balance') {
            requireValue(balance === e.before, 'balance-history-gap')
            balanceDelta += (e.after as bigint) - balance; balance = e.after as bigint
          } else {
            requireValue(e.rowId && !seenMovements.has(e.rowId), 'duplicate-movement')
            seenMovements.add(e.rowId)
            movements++; movementDelta += e.delta; reason = e.reason
            if (SALES.has(e.reason!)) requireValue(bi % 2 === 1, 'sale-outside-open-interval')
          }
        }
        requireValue(movements <= 1 && lotDelta === movementDelta && balanceDelta === movementDelta, 'transaction-mismatch')
        if (reason && SALES.has(reason)) {
          requireValue(movementDelta < 0n && lotChanges.every(({ before, after }) => before && before.eligible
            && (!before.expires || before.expires >= scope.business_date)
            && (!after || (after.quantity < before.quantity && sameLot({ ...before, quantity: after.quantity }, after)))),
          'ineligible-sale-lot')
        }
        if (reason && ['sale.return.restock', 'stock.receive', 'purchase.receive', 'stock.transfer.in'].includes(reason)) {
          requireValue(movementDelta > 0n, 'invalid-movement-sign')
        }
        if (reason && ['stock.transfer', 'stock.waste'].includes(reason)) requireValue(movementDelta < 0n, 'invalid-movement-sign')
      }
      requireValue(balance === end.balance && total(state) === balance && state.size === end.lots.size
        && [...state].every(([id, item]) => sameLot(item, end.lots.get(id) ?? null)), 'closing-mismatch')
      lastTime = end.at; lastSequence = end.cursor
    }
    requireValue(index === events.length, 'event-outside-boundaries')
    // Bind ordered rows and scope independently of JSON object key ordering.
    const evidenceSha256 = createHash('sha256').update(canonical([scope, boundaryRows, eventRows])).digest('hex')
    return { status: 'requires-authority-evidence', evidenceSha256, boundaryIds: boundaries.map(b => b.id), transactionCount: seenTransactions.size }
  } catch (error) {
    return { status: 'unknown', reason: error instanceof Incomplete ? error.message : 'invalid-evidence' }
  }
}
