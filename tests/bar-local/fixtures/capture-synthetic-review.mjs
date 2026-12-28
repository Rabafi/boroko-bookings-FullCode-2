import { mkdirSync, realpathSync, lstatSync, writeFileSync } from 'node:fs'
import path from 'node:path'

// Opt-in captures from synthetic mounted fixtures only. Never overwrite an
// existing capture or write outside the workspace's temporary area.
export async function captureSyntheticReview(page, name) {
  const run = process.env.BAR_SYNTHETIC_CAPTURE_RUN
  if (!run) return
  if (!/^[a-z0-9-]{1,60}$/.test(run) || !/^[a-z0-9-]{1,60}$/.test(name)) throw Error('Invalid synthetic capture name')
  const base = realpathSync(path.resolve('.tmp'))
  const directory = path.join(base, `bar-synthetic-review-${run}`)
  mkdirSync(directory, { recursive: true })
  if (lstatSync(directory).isSymbolicLink() || realpathSync(directory) !== directory) throw Error('Unsafe capture directory')
  writeFileSync(path.join(directory, `${name}.png`), await page.screenshot({ animations: 'disabled' }), { flag: 'wx' })
}
