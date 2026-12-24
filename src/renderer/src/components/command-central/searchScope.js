// @ts-check
/**
 * Only the currently displayed, debounced query can publish results.
 * @param {string|null} operatorScope
 * @param {string} input
 * @param {string} debounced
 * @returns {string|null}
 */
export function commandCentralSearchRequestKey(operatorScope, input, debounced) {
  const query = input.trim()
  if (!operatorScope || query.length < 2 || query !== debounced) return null
  return JSON.stringify([operatorScope, query])
}

/** @param {unknown} error */
export function commandCentralSearchErrorMessage(error) {
  const message = error && typeof error === 'object' && 'message' in error ? error.message : null
  return typeof message === 'string' && message ? message : 'Search failed'
}
