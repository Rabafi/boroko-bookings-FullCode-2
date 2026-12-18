import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel) => readFileSync(path.join(root, rel), 'utf8')

test('R05 banner renders only cross-surface states and submits nothing', () => {
  const banner = read('src/renderer/src/components/hospitality-pos/bar-local/BarLocalWorkActionBanner.jsx')
  assert.match(banner, /decision\.action === 'reconnect'/)
  assert.match(banner, /decision\.action === 'lock'/)
  assert.match(banner, /decision\.action === 'check-previous'/)
  assert.match(banner, /no-trading-permission/)
  // Presentation only: no bridge/command calls from the banner.
  assert.doesNotMatch(banner, /window\.api|bridge\.command|\.command\(|fetch\(/)
  // Documented suppressions stay explicit (My Shift inline owns these).
  assert.match(banner, /check-status \/ resolve-recount: My Shift already renders these inline/)
})

test('R05 banner is mounted in My Shift from the verified snapshot; Till mount stays pending verified reads', () => {
  const myShift = read('src/renderer/src/components/hospitality-pos/HposMyShift.jsx')
  assert.match(myShift, /BarLocalWorkActionBanner/)
  assert.match(myShift, /<BarLocalWorkActionBanner decision=\{workAction\} \/>/)
  assert.match(myShift, /deriveSurfaceWorkAction\(\{/)
  const terminal = read('src/renderer/src/components/hospitality-pos/HposTerminal.jsx')
  assert.doesNotMatch(terminal, /BarLocalWorkActionBanner/,
    'Till/Sell mount waits for verified attendance/shift/unresolved reads — never guessed snapshot fields')
})

test('W14c comparison renders only compared, complete-month, per-currency paid receipts', () => {
  const cockpit = read('src/renderer/src/components/ExecutiveCockpit.jsx')
  assert.match(cockpit, /buildScopedComparison/)
  assert.match(cockpit, /comparison\.status === 'compared'/)
  assert.match(cockpit, /today\.getMonth\(\) - 1/, 'current is the last COMPLETE month, never a partial month')
  assert.match(cockpit, /parseMoneyAmount\(inv\.amount, code\)/, 'exact minor-unit parsing, no floats')
  assert.match(cockpit, /paidComparisons\.map/)
  assert.doesNotMatch(cockpit, /compared\.push\(comparison\)\s*\)\s*\n\s*return compared\s*\n\s*\}\)\(\)\s*\n\s*const paidComparisonMonthLabel[\s\S]{0,400}insufficient/,
    'insufficient coverage renders nothing, not a fabricated delta')
})
