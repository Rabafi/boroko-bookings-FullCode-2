import fs from 'node:fs'
import { inspectGlobalListeners } from './reviewed-till-listeners.mjs'

const reviews = JSON.parse(fs.readFileSync(new URL('../fixtures/bar-global-listener-review-2026-12-22.json', import.meta.url), 'utf8'))

// The historical builder uses line anchors. Resolve each anchor by its
// reviewed registration and complete enclosing effect, including cleanup.
export function reviewedGlobalListenerMappings(root) {
  const files = new Map()
  return reviews.map(review => {
    if (!files.has(review.file)) files.set(review.file, inspectGlobalListeners(fs.readFileSync(`${root}/${review.file}`, 'utf8'), review.file))
    const matches = files.get(review.file).filter(listener => listener.target === review.target
      && listener.event === review.event && listener.callback === review.callback && listener.capture === review.capture
      && listener.effectHash === review.effectHash && listener.effectText.includes(review.marker))
    if (matches.length !== 1) throw new Error(`Review required for ${review.file} ${review.event} ${review.callback}.`)
    return { ...review, currentLine: matches[0].line }
  })
}
