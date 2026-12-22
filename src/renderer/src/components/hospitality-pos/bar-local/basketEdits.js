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
