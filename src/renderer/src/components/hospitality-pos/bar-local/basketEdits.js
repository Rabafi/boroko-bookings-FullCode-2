// @ts-check

/** @param {unknown} raw @returns {number|null} */
export function parseQuickQuantity(raw) {
  const text = String(raw ?? '').trim()
  if (!/^\d+$/.test(text)) return null
  const quantity = Number(text)
  return Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= 99 ? quantity : null
}

/**
 * Reverse an uncommitted addition only while the line still has the
 * quantity observed when it was added. Subsequent edits require a fresh action.
 * @template {{id: string|number, menu_item_id: string, quantity: number}} T
 * @param {T[]} lines
 * @param {{lineId:string|number, menuItemId:string, quantity:number, previousQuantity:number}} addition
 * @returns {T[]}
 */
export function undoBasketAddition(lines, addition) {
  const line = lines.find((item) => item.id === addition.lineId && item.menu_item_id === addition.menuItemId)
  if (!line || line.quantity !== addition.previousQuantity + addition.quantity) return lines
  return lines.flatMap((item) => item !== line ? [item]
    : addition.previousQuantity === 0 ? [] : [{ ...item, quantity: addition.previousQuantity }])
}

export const BASKET_HISTORY_LIMIT = 20
const sameLine = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

// Store only changed lines, including their modifiers and original positions.
// Basket data is plain JSON and the history is deliberately memory-only.
export function createBasketInverse(before, after, label) {
  if (!Array.isArray(before) || !Array.isArray(after)) return null
  const old = new Map(before.map((line, index) => [line.id, { line, index }]))
  const next = new Map(after.map((line, index) => [line.id, { line, index }]))
  if (old.size !== before.length || next.size !== after.length) return null
  const changes = []
  for (const id of new Set([...old.keys(), ...next.keys()])) {
    const previous = old.get(id), current = next.get(id)
    if (!sameLine(previous?.line, current?.line)) changes.push({ id, before: previous?.line || null,
      after: current?.line || null, index: previous?.index ?? -1 })
  }
  return changes.length ? { label, changes } : null
}

// A changed target invalidates the inverse. The caller must verify current
// catalogue, prices and stock before accepting the returned basket.
export function applyBasketInverse(lines, inverse, validate = (_lines, _inverse) => true) {
  if (!Array.isArray(lines) || !Array.isArray(inverse?.changes)) return null
  for (const change of inverse.changes) {
    const matches = lines.filter(line => line.id === change.id)
    if (matches.length > 1 || !sameLine(matches[0], change.after)) return null
  }
  const ids = new Set(inverse.changes.map(change => change.id))
  const restored = lines.filter(line => !ids.has(line.id))
  for (const change of inverse.changes.filter(change => change.before).sort((a, b) => a.index - b.index)) {
    restored.splice(Math.min(change.index, restored.length), 0, change.before)
  }
  return validate(restored, inverse) ? restored : null
}

export function appendBasketInverse(history, inverse) {
  return inverse ? [...history, inverse].slice(-BASKET_HISTORY_LIMIT) : history
}
