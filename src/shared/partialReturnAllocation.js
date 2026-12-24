// Calculate evidence from certified original amounts and linked lot quantities.
// The service must lock the original line and compare the revision in its
// transaction before recording the returned allocation.
const fail = code => { throw Object.assign(new Error(code), { code }) }
const natural = n => Number.isSafeInteger(n) && n >= 0
const id = v => typeof v === 'string' && v.length > 0 && v.length <= 120 && !/\s/.test(v)
const roundShare = (amount, quantity, total) => {
  const n = BigInt(amount) * BigInt(quantity), d = BigInt(total)
  return Number((n + d / 2n) / d)
}

function lotQuantities(rows) {
  if (!Array.isArray(rows) || !rows.length) fail('RETURN_LINKAGE_UNSUPPORTED')
  const result = new Map()
  for (const row of rows) {
    if (!row || !id(row.id) || result.has(row.id) || !natural(row.quantityMicros) || !row.quantityMicros) fail('RETURN_LINKAGE_UNSUPPORTED')
    result.set(row.id, row.quantityMicros)
  }
  return result
}

function sum(values) {
  const total = [...values].reduce((n, v) => n + BigInt(v), 0n)
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) fail('RETURN_ALLOCATION_INVALID')
  return Number(total)
}

/**
 * All quantities use integer stock micros and all money uses currency minor
 * units. Lot costs must already reconcile to the original posted COGS.
 * Prior entries are immutable allocations in commit order. The request names
 * the actual linked lots from stock evidence. A caller must persist with a
 * transactional revision check and retain the same operation ID on retry.
 */
export function calculatePartialReturnAllocation({ original, prior, request, revision, expectedRevision }) {
  if (!original || !id(original.lineId) || !natural(original.quantityMicros) || !original.quantityMicros
    || !['grossCents', 'discountCents', 'taxCents', 'postedCostCents'].every(k => natural(original[k]))
    || original.discountCents > original.grossCents || !Array.isArray(original.lots)
    || !Array.isArray(prior) || !request || !id(request.operationId)
    || !natural(request.quantityMicros) || !request.quantityMicros
    || !natural(revision) || !natural(expectedRevision)) fail('RETURN_ALLOCATION_INVALID')
  const lotQty = lotQuantities(original.lots)
  const originals = new Map(original.lots.map(lot => {
    if (!natural(lot.costCents)) fail('RETURN_LINKAGE_UNSUPPORTED')
    return [lot.id, lot]
  }))
  if (sum(lotQty.values()) !== original.quantityMicros
    || sum(original.lots.map(lot => lot.costCents)) !== original.postedCostCents) fail('RETURN_LINKAGE_UNSUPPORTED')

  const state = { quantityMicros: 0, grossCents: 0, discountCents: 0, taxCents: 0,
    lots: new Map(), operations: new Map() }
  const allocate = entry => {
    if (!entry || !id(entry.operationId) || !natural(entry.quantityMicros) || !entry.quantityMicros) fail('RETURN_ALLOCATION_INVALID')
    const quantities = lotQuantities(entry.lots)
    if (sum(quantities.values()) !== entry.quantityMicros) fail('RETURN_LINKAGE_UNSUPPORTED')
    if (entry.quantityMicros > original.quantityMicros - state.quantityMicros) fail('RETURN_EXCEEDS_ORIGINAL')
    const cumulative = state.quantityMicros + entry.quantityMicros
    const allocation = { operationId: entry.operationId, lineId: original.lineId, quantityMicros: entry.quantityMicros }
    for (const field of ['grossCents', 'discountCents', 'taxCents']) {
      const target = roundShare(original[field], cumulative, original.quantityMicros)
      allocation[field] = target - state[field]
      if (allocation[field] < 0) fail('RETURN_ALLOCATION_INVALID')
    }
    allocation.netCents = allocation.grossCents - allocation.discountCents
    if (allocation.netCents < 0) fail('RETURN_ALLOCATION_INVALID')
    allocation.lots = [...quantities].sort(([a], [b]) => a.localeCompare(b)).map(([lotId, quantityMicros]) => {
      const lot = originals.get(lotId), used = state.lots.get(lotId) || { quantityMicros: 0, costCents: 0 }
      if (!lot) fail('RETURN_LINKAGE_UNSUPPORTED')
      if (quantityMicros > lot.quantityMicros - used.quantityMicros) fail('RETURN_EXCEEDS_ORIGINAL')
      const costCents = roundShare(lot.costCents, used.quantityMicros + quantityMicros, lot.quantityMicros) - used.costCents
      if (costCents < 0 || costCents > lot.costCents - used.costCents) fail('RETURN_ALLOCATION_INVALID')
      return { id: lotId, quantityMicros, costCents }
    })
    allocation.costCents = sum(allocation.lots.map(lot => lot.costCents))
    const totalNet = cumulative === original.quantityMicros ? original.grossCents - original.discountCents
      : roundShare(original.grossCents, cumulative, original.quantityMicros) - roundShare(original.discountCents, cumulative, original.quantityMicros)
    if (totalNet < 0 || totalNet > original.grossCents - original.discountCents
      || allocation.netCents > original.grossCents - original.discountCents - (state.grossCents - state.discountCents)) fail('RETURN_ALLOCATION_INVALID')
    return allocation
  }

  for (const entry of prior) {
    if (state.operations.has(entry?.operationId)) fail('RETURN_OPERATION_CONFLICT')
    const computed = allocate(entry)
    if (entry.lineId !== computed.lineId || ['grossCents', 'discountCents', 'taxCents', 'netCents', 'costCents'].some(k => entry[k] !== computed[k])
      || entry.lots.some(lot => !computed.lots.some(c => c.id === lot.id && c.costCents === lot.costCents))) fail('RETURN_ALLOCATION_INVALID')
    state.quantityMicros += computed.quantityMicros
    for (const field of ['grossCents', 'discountCents', 'taxCents']) state[field] += computed[field]
    for (const lot of computed.lots) {
      const used = state.lots.get(lot.id) || { quantityMicros: 0, costCents: 0 }
      state.lots.set(lot.id, { quantityMicros: used.quantityMicros + lot.quantityMicros, costCents: used.costCents + lot.costCents })
    }
    state.operations.set(computed.operationId, computed)
  }
  const existing = state.operations.get(request.operationId)
  if (existing) {
    const wanted = lotQuantities(request.lots)
    if (existing.quantityMicros !== request.quantityMicros || wanted.size !== existing.lots.length
      || existing.lots.some(lot => wanted.get(lot.id) !== lot.quantityMicros)) fail('RETURN_OPERATION_CONFLICT')
    return { status: 'replay', allocation: existing, expectedRevision: revision }
  }
  if (revision !== expectedRevision) fail('RETURN_REVISION_CHANGED')
  return { status: 'allocated', allocation: allocate(request), expectedRevision: revision }
}
