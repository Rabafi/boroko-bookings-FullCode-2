import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

// Create a new review set from the opt-in synthetic browser captures only.
const root = realpathSync(process.cwd())
const scratch = realpathSync(path.join(root, '.tmp'))
const parent = realpathSync(path.join(root, 'docs/bar-manual/assets/screenshots'))
const output = path.join(parent, 'review-20261227')
const runs = ['dec27-final-v2', 'dec27-final-sell']
const sources = runs.map(run => {
  const directory = realpathSync(path.join(scratch, `bar-synthetic-review-${run}`))
  if (path.dirname(directory) !== scratch) throw Error('Unexpected capture location')
  return directory
})
const entries = [
  { name: 'today', source: 0, file: 'today-1366.png', points: [[105, 225], [105, 402], [105, 727]], caption: 'Current business-day overview, recommended action and previous-day briefing.' },
  { name: 'sell', source: 1, file: 'sell-1366.png', points: [[103, 8], [24, 78], [23, 203]], caption: 'Compact Sell controls, Till access and product price check.' },
  { name: 'price-tools', source: 0, file: 'products-price-history-1366.png', points: [[734, 12], [752, 338], [1257, 19]], caption: 'Product price review sheet, selection controls and close action.' },
  { name: 'devices', source: 0, file: 'devices-1366.png', points: [[18, 10], [18, 150], [18, 365], [18, 485], [18, 558]], caption: 'Local receipt printer, scanner, drawer, card terminal and display settings.' }
]
const hash = data => createHash('sha256').update(data).digest('hex')
mkdirSync(output) // Refuse to overwrite a previous review.
const results = []
for (const entry of entries) {
  const raw = readFileSync(path.join(sources[entry.source], entry.file))
  const marks = entry.points.map(([x, y], index) => `<g><circle cx="${x + 12}" cy="${y + 12}" r="11" fill="#8f2e16" stroke="white" stroke-width="2"/><text x="${x + 12}" y="${y + 16}" text-anchor="middle" font-family="Arial,sans-serif" font-weight="bold" font-size="13" fill="white">${index + 1}</text></g>`).join('')
  const overlay = Buffer.from(`<svg width="1366" height="768" xmlns="http://www.w3.org/2000/svg">${marks}</svg>`)
  const annotated = await sharp(raw).composite([{ input: overlay }]).png().toBuffer()
  writeFileSync(path.join(output, `${entry.name}-raw.png`), raw, { flag: 'wx' })
  writeFileSync(path.join(output, `${entry.name}-annotated.png`), annotated, { flag: 'wx' })
  results.push({ name: entry.name, caption: entry.caption, points: entry.points, raw_sha256: hash(raw), annotated_sha256: hash(annotated) })
}
const files = [
  'src/renderer/src/components/hospitality-pos/HposManageHub.jsx',
  'src/renderer/src/components/hospitality-pos/bar-local/BarTodayOverview.jsx',
  'src/renderer/src/components/hospitality-pos/HposTerminal.jsx',
  'src/renderer/src/components/hospitality-pos/HposMenu.jsx',
  'src/renderer/src/components/hospitality-pos/HposSystemHealth.jsx',
  'src/renderer/src/styles/hospitality-pos.css',
  'src/renderer/src/components/hospitality-pos/bar-local/catalogue-price-tools.css'
]
const source_sha256_lf = Object.fromEntries(files.map(file => [file, hash(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'))]))
writeFileSync(path.join(output, 'manifest.json'), JSON.stringify({ scope: 'Synthetic mounted component fixtures at 1366×768. No customer data, installed proof or guide approval.', source_sha256_lf, results }, null, 2) + '\n', { flag: 'wx' })
