import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
const require = createRequire(import.meta.url)
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const currentPath = resolve(repo, 'src/renderer/src/components/AdminToday.jsx')

// CC06 contract: AdminToday is a ranked work list over the existing
// getAdminToday task types. Failed/missing sources render as unavailable
// (never zero); live work ranks immediate -> waiting/overdue -> upcoming.
function findNodes(tree, predicate, found = []) {
  if (!tree || typeof tree !== 'object') return found
  if (predicate(tree)) found.push(tree)
  const children = tree.props?.children
  for (const child of Array.isArray(children) ? children : [children]) findNodes(child, predicate, found)
  return found
}
function allText(tree) {
  if (typeof tree === 'string') return tree
  if (!tree || typeof tree !== 'object') return ''
  const children = tree.props?.children
  return (Array.isArray(children) ? children : [children]).map(allText).join(' ')
}

let fixture = { data: null, error: null }
function runCurrent() {
  const states = []
  let index = 0
  const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'Fragment' }
  const react = {
    useState(initial) { const slot = index++; if (!(slot in states)) states[slot] = initial; return [states[slot], (next) => { states[slot] = typeof next === 'function' ? next(states[slot]) : next }] },
    useEffect() {},
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useRef(initial) { return { current: initial } },
  }
  const icons = new Proxy({}, { get: (_t, key) => String(key) })
  const loadReal = (rel) => require(resolve(repo, rel))
  const mockRequire = (specifier) => {
    if (specifier === 'react') return react
    if (specifier === 'react/jsx-runtime') return jsx
    if (specifier === 'lucide-react') return icons
    if (specifier === './shared/ErrorNotice') return { ErrorNotice: 'ErrorNotice' }
    if (specifier === '../utils/useScopedRead') return { useScopedRead: () => ({ data: fixture.data, error: fixture.error, loading: false, reload() {} }) }
    if (specifier === './command-central/workList.js') return loadReal('src/renderer/src/components/command-central/workList.js')
    if (specifier === '../../utils/commandCentralCards.js') return loadReal('src/renderer/src/utils/commandCentralCards.js')
    if (specifier === '../../utils/adminMetrics.js') return loadReal('src/renderer/src/utils/adminMetrics.js')
    throw new Error(`Unexpected import: ${specifier}`)
  }
  const source = readFileSync(currentPath, 'utf8')
  const code = require('esbuild').transformSync(source, { loader: 'jsx', format: 'cjs', target: 'es2022', jsx: 'automatic' }).code
  const module = { exports: {} }
  new Function('require', 'module', 'exports', 'window', code)(mockRequire, module, module.exports, { api: {} })
  index = 0
  return module.exports.default({})
}

test('AdminToday renders the CC06 ranked work list from verified data', () => {
  fixture = {
    data: {
      summary: { overdue_bookings_count: 1, overdue_bookings_total: '40', failed_devices_count: 0, urgent_tickets_count: 0, lead_followups_count: 0 },
      overdue_bookings: [{ booking_number: 7, lodge_name: 'Lodge', balance: '40', days_overdue: 2, payment_status: 'unpaid' }],
      failed_devices: [], urgent_tickets: [], lead_followups: [], trials_ending: [], recent_payments: []
    },
    error: null
  }
  const text = allText(runCurrent())
  assert.match(text, /#7 — Lodge/)
  assert.match(text, /Waiting \/ overdue/)
})

test('AdminToday shows unavailable (never zero) when the read failed or returned nothing', () => {
  fixture = { data: null, error: null }
  const emptyText = allText(runCurrent())
  assert.match(emptyText, /unavailable/i)
  fixture = { data: null, error: { message: 'service unavailable' } }
  const errorText = allText(runCurrent())
  assert.match(errorText, /could not be verified/)
  assert.match(errorText, /unavailable — not counted as zero/)
})
