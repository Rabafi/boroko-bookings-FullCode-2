// @ts-check
/**
 * Paged recovery-point timeline (RS04): stable newest-first ordering
 * (created_at desc, id desc tie-break) with an opaque cursor so older
 * pages never repeat or skip rows when timestamps tie. Items without a
 * parseable timestamp sort last; the cursor encodes the last shown
 * item's (timeMs, id) pair exactly.
 */

export const RECOVERY_TIMELINE_PAGE_SIZE = 10

// Summarize only dated evidence returned by the verified protection reads.
// The full recovery-base inventory remains separately paged below.
/** @param {unknown} snapshot @returns {Array<{id: string, created_at: string, label: string}>} */
export function recoveryEvidenceTimeline(snapshot) {
  /** @param {any} value */
  const fact = (value) => value && typeof value === 'object' && value.read === 'available' ? value.value : null
  const source = /** @type {Record<string, any>} */ (snapshot && typeof snapshot === 'object' ? snapshot : {})
  const rows = []
  /** @param {string} id @param {unknown} at @param {string} label */
  const add = (id, at, label) => {
    if (typeof at === 'string' && Number.isFinite(Date.parse(at))) rows.push({ id, created_at: at, label })
  }
  const save = fact(source.pcSave)
  const copy = fact(source.independentCopy)
  const test = fact(source.lastTest)
  add('local-save', save?.createdAt, 'Local backup saved')
  if (copy?.state === 'available') add('copy', copy.createdAt, 'Recovery copy recorded')
  add('test', test?.completedAt, 'Isolated restore verified')
  const attempt = source.mostRecentAttempt
  if (attempt) add('attempt', attempt.at, `Latest scheduled attempt · ${typeof attempt.result === 'string' ? attempt.result : 'result unknown'}`)
  return /** @type {Array<{id: string, created_at: string, label: string}>} */ (sortRecoveryTimeline(rows))
}

/** @param {unknown} item @returns {number} */
function timeOf(item) {
  const raw = item && typeof item === 'object' ? /** @type {Record<string, unknown>} */ (item).created_at : null
  const time = typeof raw === 'string' ? Date.parse(raw) : Number.NaN
  return Number.isFinite(time) ? time : -Infinity
}

/** @param {unknown} item @returns {string} */
function idOf(item) {
  return item && typeof item === 'object' ? String(/** @type {Record<string, unknown>} */ (item).id || '') : ''
}

/**
 * @param {unknown} packages
 * @returns {Array<Record<string, unknown>>}
 */
export function sortRecoveryTimeline(packages) {
  const list = Array.isArray(packages) ? packages.filter((item) => item && typeof item === 'object') : []
  return [...list].sort((a, b) => {
    const at = timeOf(a)
    const bt = timeOf(b)
    if (at !== bt) return bt - at
    return idOf(b).localeCompare(idOf(a))
  })
}

/**
 * @param {unknown} packages
 * @param {{limit?: unknown, cursor?: unknown}} [options]
 * @returns {{items: Array<Record<string, unknown>>, total: number, hasMore: boolean, nextCursor: string | null}}
 */
export function paginateRecoveryTimeline(packages, options = {}) {
  const sorted = sortRecoveryTimeline(packages)
  const requested = Number(options?.limit)
  const limit = Number.isSafeInteger(requested) && requested > 0
    ? Math.min(requested, 100)
    : RECOVERY_TIMELINE_PAGE_SIZE
  let start = 0
  const cursor = typeof options?.cursor === 'string' ? options.cursor : null
  if (cursor) {
    const separator = cursor.lastIndexOf('|')
    const cursorTime = separator > 0 ? Number(cursor.slice(0, separator)) : Number.NaN
    const cursorId = separator > 0 ? cursor.slice(separator + 1) : ''
    start = sorted.findIndex((item) => {
      const time = timeOf(item)
      return time < cursorTime || (time === cursorTime && idOf(item) < cursorId)
    })
    if (start === -1) start = sorted.length
  }
  const items = sorted.slice(start, start + limit)
  const last = items[items.length - 1]
  return {
    items,
    total: sorted.length,
    hasMore: start + items.length < sorted.length,
    nextCursor: last ? `${timeOf(last)}|${idOf(last)}` : null
  }
}
