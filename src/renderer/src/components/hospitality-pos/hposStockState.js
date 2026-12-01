/** @typedef {'receive'|'count'|'waste'} StockQuantityMode */
/**
 * @typedef {{ok: false, code: 'blank'|'non_finite'|'not_positive'|'negative', message: string}
 *   | {ok: true, code: 'valid', quantity: number}} StockQuantityValidationResult
 */
/**
 * @param {unknown} rawValue
 * @param {StockQuantityMode} mode
 * @returns {StockQuantityValidationResult}
 */
export function validateSingleStockQuantity(rawValue, mode) {
  const raw = String(rawValue ?? '').trim()
  if (!raw) {
    return {
      ok: false,
      code: 'blank',
      message: mode === 'receive'
        ? 'Enter a positive quantity received.'
        : mode === 'waste'
        ? 'Enter a positive quantity wasted.'
        : 'Enter a physical quantity, including 0 when the count is zero.'
    }
  }

  const quantity = Number(raw)
  if (!Number.isFinite(quantity)) {
    return {
      ok: false,
      code: 'non_finite',
      message: 'Enter a finite numeric quantity.'
    }
  }

  if (mode === 'receive' && quantity <= 0) {
    return { ok: false, code: 'not_positive', message: 'Receive quantity must be greater than zero.' }
  }

  if (mode === 'waste' && quantity <= 0) {
    return { ok: false, code: 'not_positive', message: 'Waste quantity must be greater than zero.' }
  }

  if (mode === 'count' && quantity < 0) {
    return { ok: false, code: 'negative', message: 'Physical count must be zero or more.' }
  }

  return { ok: true, code: 'valid', quantity }
}

/** @typedef {{offline?: unknown, queued?: unknown, provisional?: unknown, server_complete?: unknown}} StockMutationOutcomeReadExpectedView */
/** @param {unknown} [result={}] Expected result fields from the existing inventory mutation envelopes; no runtime validation is implied. */
export function isPendingStockMutation(result = {}) {
  return (/** @type {StockMutationOutcomeReadExpectedView|null|undefined} */ (result))?.offline === true
    || (/** @type {StockMutationOutcomeReadExpectedView|null|undefined} */ (result))?.queued === true
    || (/** @type {StockMutationOutcomeReadExpectedView|null|undefined} */ (result))?.provisional === true
    || (/** @type {StockMutationOutcomeReadExpectedView|null|undefined} */ (result))?.server_complete === false
}

/**
 * @param {StockQuantityMode} mode
 * @param {unknown} itemName Expected inventory name; concatenation below preserves the existing JS coercion.
 * @param {unknown} result
 * @returns {string}
 */
export function formatStockMutationNotice(mode, itemName, result) {
  const subject = mode === 'count' ? 'Physical count' : mode === 'waste' ? 'Waste' : 'Delivery'
  // This assertion only documents the expected stock-name field; it is erased at runtime.
  if (isPendingStockMutation(result)) {
    return subject + ' for ' + (/** @type {string} */ (itemName)) + ' was saved provisionally and is pending server confirmation. It is not yet server-posted.'
  }
  return subject + ' for ' + (/** @type {string} */ (itemName)) + ' was posted to the server.'
}
