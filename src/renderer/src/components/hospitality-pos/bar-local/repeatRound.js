// @ts-check
import { moneyToCents } from './tenderMath.js'

/**
 * Repeat-last-round preview resolution (W10). Pure: given a verified tab
 * detail, its provenance rows (tab.provenance) and the current verified
 * menu, decide whether the latest committed tab.add round can be offered
 * whole, or the operator must choose lines explicitly. Never guesses a
 * round: split/merge-created lines, partially cancelled rounds and
 * ambiguous commit order all degrade to explicit manual selection.
 *
 * Preview prices replicate the server formula exactly
 * (round(product.price + sum(selected modifier price_delta), 2)) and are
 * bound at submit time via expected_unit_prices (0247 wrapper refuses
 * PRICE_CHANGED atomically if the catalogue moved since the preview).
 */

/** @param {unknown} snapshot modifier_snapshot jsonb from the tab line */
export function modifierIdsOfSnapshot(snapshot) {
  if (!Array.isArray(snapshot)) return []
  /** @type {string[]} */ const ids = []
  for (const entry of snapshot) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const record = /** @type {Record<string, unknown>} */ (entry)
    const id = record.option_id || record.modifier_option_id || record.optionId || record.id
    if (typeof id === 'string' && id) ids.push(id)
  }
  return ids
}

/** Signed money parse: modifier deltas may be negative; prices may not. */
/** @param {unknown} value @returns {number|null} */
function signedMoneyToCents(value) {
  const text = String(value ?? '').trim()
  if (text.startsWith('-')) {
    const absolute = moneyToCents(text.slice(1))
    return absolute === null ? null : -absolute
  }
  return moneyToCents(text)
}

/**
 * @param {Record<string, unknown>} product menu row
 * @returns {Map<string, {id:string, name:string, priceDeltaCents:number|null}>}
 */
function menuOptionsById(product) {
  /** @type {Map<string, {id:string, name:string, priceDeltaCents:number|null}>} */ const options = new Map()
  const groups = Array.isArray(product?.modifier_groups) ? product.modifier_groups : []
  for (const group of groups) {
    const groupRecord = /** @type {Record<string, unknown>} */ (group || {})
    const groupOptions = Array.isArray(groupRecord.options) ? groupRecord.options : []
    for (const rawOption of groupOptions) {
      const option = /** @type {Record<string, unknown>} */ (rawOption || {})
      const id = String(option.option_id || option.modifier_option_id || option.id || '')
      if (!id || options.has(id)) continue
      const delta = option.price_delta == null ? '0' : String(option.price_delta)
      options.set(id, {
        id,
        name: String(option.name || option.option_name || ''),
        priceDeltaCents: signedMoneyToCents(delta)
      })
    }
  }
  return options
}

const BLOCKING_ISSUES = new Set(['removed', 'unavailable', 'modifier-removed', 'price-unverified', 'ambiguous-line'])

/** @param {unknown} value @returns {number|null} */
function positiveSequence(value) {
  if (!(typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value))) return null
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : null
}

/**
 * @param {{tab: Record<string, unknown>, provenance: Record<string, unknown>|null, menuItems: Array<Record<string, unknown>>}} input
 * @returns {{mode:'last-round'|'manual', reason:string|null, tabId:string, tableLabel:string,
 *   expectedVersion:number, items:Array<{tabLineId:string, productId:string, name:string, quantity:number,
 *   modifiers:string[], notes:string, expectedUnitPriceCents:number|null, originalUnitPriceCents:number|null,
 *   priceChanged:boolean, issues:string[], selectable:boolean}>}}
 */
export function buildRepeatPreview({ tab, provenance, menuItems }) {
  const tabRecord = (tab && typeof tab === 'object' ? tab : {})
  const tabId = String(tabRecord.tab_id || tabRecord.id || '')
  const expectedVersion = Number(tabRecord.version)
  const lines = Array.isArray(tabRecord.lines) ? tabRecord.lines : []
  const provLines = Array.isArray(provenance?.lines) ? provenance.lines : []
  /** @type {Map<string, Record<string, unknown>>} */ const provByLineId = new Map()
  const ambiguousLineIds = new Set()
  let ambiguousProvenance = false
  for (const raw of provLines) {
    const row = /** @type {Record<string, unknown>} */ (raw || {})
    if (!row.tab_line_id) continue
    const id = String(row.tab_line_id)
    if (provByLineId.has(id) || ambiguousLineIds.has(id)) {
      provByLineId.delete(id)
      ambiguousLineIds.add(id)
      ambiguousProvenance = true
    } else provByLineId.set(id, row)
  }
  /** @type {Map<string, Record<string, unknown>>} */ const menuById = new Map()
  for (const raw of (Array.isArray(menuItems) ? menuItems : [])) {
    const product = /** @type {Record<string, unknown>} */ (raw || {})
    if (product.id) menuById.set(String(product.id), product)
  }

  const lineIdOf = (/** @type {Record<string, unknown>} */ line) => String(line.tab_line_id || line.id || '')
  const isOpen = (/** @type {Record<string, unknown>} */ line) => String(line.status || 'open') === 'open'
  const lineIds = new Set()
  for (const raw of lines) {
    const id = lineIdOf(/** @type {Record<string, unknown>} */ (raw || {}))
    if (!id || lineIds.has(id)) { ambiguousLineIds.add(id); ambiguousProvenance = true }
    lineIds.add(id)
  }

  // Group lines by their originating committed tab.add operation. A group
  // is whole only when every line the operation created is still on THIS
  // tab (operation_tab_id + operation_line_count): split/merge keep line
  // and operation ids while moving lines between tabs, which must degrade
  // to explicit selection rather than a guessed round.
  /** @type {Map<string, {operationId:string, seq:number|null, lines:Record<string, unknown>[], operationTabId:string|null, operationLineCount:number|null}>} */ const groups = new Map()
  let sawNonAdditionLine = false
  for (const rawLine of lines) {
    const line = /** @type {Record<string, unknown>} */ (rawLine || {})
    const prov = provByLineId.get(lineIdOf(line))
    if (!prov || prov.is_tab_add !== true || !prov.operation_id) {
      sawNonAdditionLine = true
      continue
    }
    const key = String(prov.operation_id)
    const seq = positiveSequence(prov.addition_commit_sequence)
    const operationTabId = prov.operation_tab_id ? String(prov.operation_tab_id) : null
    const operationLineCount = positiveSequence(prov.operation_line_count)
    if (seq === null) ambiguousProvenance = true
    const existing = groups.get(key)
    if (existing) {
      existing.lines.push(line)
      if (existing.seq !== seq || existing.operationTabId !== operationTabId
        || existing.operationLineCount !== operationLineCount) ambiguousProvenance = true
    } else {
      groups.set(key, {
        operationId: key,
        seq,
        lines: [line],
        operationTabId,
        operationLineCount
      })
    }
  }

  let mode = /** @type {'last-round'|'manual'} */ ('manual')
  /** @type {string|null} */ let reason = null
  /** @type {Record<string, unknown>[]} */ let candidates = []
  if (groups.size === 0) {
    reason = ambiguousProvenance ? 'ambiguous-round' : provLines.length === 0 ? 'no-provenance' : 'no-additions'
    candidates = lines.filter((line) => isOpen(/** @type {Record<string, unknown>} */ (line)))
  } else {
    const sorted = [...groups.values()].sort((a, b) =>
      ((b.seq ?? -1) - (a.seq ?? -1)) || (a.operationId < b.operationId ? -1 : 1))
    const latest = sorted[0]
    const tiedAtTop = sorted.length > 1 && latest.seq !== null && sorted[1].seq === latest.seq
    const wholeHere = latest.operationTabId === tabId
      && latest.operationLineCount !== null && Number.isSafeInteger(latest.operationLineCount)
      && latest.lines.length === latest.operationLineCount
    const complete = latest.seq !== null && Number.isSafeInteger(latest.seq)
      && wholeHere
      && latest.lines.every((line) => isOpen(line))
    if (complete && !tiedAtTop && !ambiguousProvenance) {
      mode = 'last-round'
      candidates = latest.lines
    } else {
      reason = ambiguousProvenance || tiedAtTop || latest.seq === null ? 'ambiguous-round' : 'partial-round'
      candidates = lines.filter((line) => isOpen(/** @type {Record<string, unknown>} */ (line)))
    }
    if (mode === 'manual' && !reason && sawNonAdditionLine) reason = 'mixed-provenance'
  }

  const items = candidates.map((rawLine) => {
    const line = /** @type {Record<string, unknown>} */ (rawLine || {})
    const prov = provByLineId.get(lineIdOf(line))
    const productId = String(line.product_id || '')
    const product = menuById.get(productId)
    const modifierIds = modifierIdsOfSnapshot(prov?.modifier_snapshot ?? line.modifier_snapshot)
    /** @type {string[]} */ const issues = []
    if (ambiguousLineIds.has(lineIdOf(line))) issues.push('ambiguous-line')
    /** @type {number|null} */ let expectedUnitPriceCents = null
    const originalUnitPriceCents = moneyToCents(line.unit_price == null ? '' : String(line.unit_price))
    if (!product) {
      issues.push('removed')
    } else {
      if (product.is_available === false || product.available === false) issues.push('unavailable')
      const options = menuOptionsById(product)
      let deltaSum = 0
      let modifierProblem = false
      for (const modifierId of modifierIds) {
        const option = options.get(modifierId)
        if (!option || option.priceDeltaCents === null) { modifierProblem = true; break }
        deltaSum += option.priceDeltaCents
      }
      const baseCents = moneyToCents(product.price == null ? '' : String(product.price))
      if (modifierProblem) issues.push('modifier-removed')
      if (baseCents === null) issues.push('price-unverified')
      else if (!modifierProblem) expectedUnitPriceCents = baseCents + deltaSum
      if (product.inventory_item_id) {
        const onHand = Number(product.stock_quantity)
        if (Number.isFinite(onHand) && onHand < Number(line.quantity || 0)) issues.push('low-stock')
      }
    }
    const selectable = !issues.some((issue) => BLOCKING_ISSUES.has(issue)) && expectedUnitPriceCents !== null
    return {
      tabLineId: lineIdOf(line),
      productId,
      name: String(product?.name || line.name || 'Removed product'),
      quantity: Number(line.quantity || 0),
      modifiers: modifierIds,
      notes: String(line.notes || ''),
      expectedUnitPriceCents,
      originalUnitPriceCents,
      priceChanged: expectedUnitPriceCents !== null && originalUnitPriceCents !== null
        && expectedUnitPriceCents !== originalUnitPriceCents,
      issues,
      selectable
    }
  })

  return {
    mode,
    reason,
    tabId,
    tableLabel: String(tabRecord.table_label || ''),
    expectedVersion,
    items
  }
}
