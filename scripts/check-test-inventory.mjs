#!/usr/bin/env node
// NEXT-01: fail on duplicate package.json script keys, missing registered
// test files, or a Bar suite discovery that finds nothing. Compares the
// run-bar-suite registry against the actual test tree.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const findings = []

const pkgRaw = readFileSync(path.join(root, 'package.json'), 'utf8')
const seen = new Set()
for (const match of pkgRaw.matchAll(/^    "([^"]+)":/gm)) {
  if (seen.has(match[1])) findings.push(`duplicate package.json key: ${match[1]}`)
  seen.add(match[1])
}

// Suite registry integrity.
const suiteModule = await import(pathToFileURLSafe(path.join(root, 'tests/run-bar-suite.mjs')))
function pathToFileURLSafe(p) { return new URL(`file://${p.replace(/\\/g, '/')}`) }
const { collectBarTests, BAR_LOCAL_SUITE_FILES } = suiteModule
const testsDir = path.join(root, 'tests')
const discovered = collectBarTests(readdirSync(testsDir))
if (discovered.length === 0) findings.push('run-bar-suite discovered zero bar-*.test.mjs files')
for (const file of BAR_LOCAL_SUITE_FILES) {
  if (!existsSync(path.join(testsDir, file))) findings.push(`registered suite file missing: tests/${file}`)
}
for (const file of discovered) {
  if (!existsSync(path.join(testsDir, file))) findings.push(`discovered suite file missing: tests/${file}`)
}
// Critical suites the final gate relies on must exist on disk.
for (const required of [
  'tests/bar-rendered-recovery.test.mjs',
  'tests/bar-binding-check.test.mjs',
  'tests/bar-guides-contract.test.mjs',
  'services/bar-local/tests/db-physical-recovery.test.mjs',
  'services/bar-local/tests/db-daily-count-plans.test.mjs',
  'tests/command-central-scoped-support.test.mjs',
  'tests/command-central-company-lifecycle-intent.test.mjs',
  'tests/run-command-central-support-disposable-postgres.ps1',
  'services/bar-local/tests/native-hpos-menu-rendered-smoke.test.mjs',
  'services/bar-local/tests/native-hpos-stock-rendered-smoke.test.mjs',
  'services/bar-local/tests/api-period-close-parity.test.mjs',
  'legacy-pos/tests/bar-local-receipt-printer.test.mjs',
  'legacy-pos/tests/bar-local-readiness-ui.test.mjs'
]) {
  if (!existsSync(path.join(root, required))) findings.push(`critical suite missing: ${required}`)
}

console.log(`inventory: ${discovered.length} bar-*.test.mjs + ${BAR_LOCAL_SUITE_FILES.length} registered bar-local files`)
if (findings.length) {
  for (const finding of findings) console.log(`FINDING ${finding}`)
  process.exit(1)
}
console.log('inventory OK: no duplicate keys, all registered/critical suites present')
