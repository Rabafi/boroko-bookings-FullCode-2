import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { childProcessExitCode } from '../scripts/test-run-result.mjs'
import { BAR_TEST_SHARD_SIZE, BAR_TEST_WORKERS, collectBarTests, createBarTestShards, runBarSuite } from './run-bar-suite.mjs'
import { rejectsSqlState } from './helpers/sql-state.mjs'
import { REQUIRED_BAR_DISCOVERY, REQUIRED_BAR_REGISTRATIONS, validateBarTestInventory } from '../scripts/bar-test-inventory.mjs'
import { discoverRestaurantSuites, runRestaurantSuite, selectRestaurantSuites } from './run-restaurant-suite.mjs'
const log = { log() {}, error() {} }

test('Bar inventory requires critical tests to be executed exactly once', () => {
  const discovered = [...REQUIRED_BAR_DISCOVERY], registered = [...REQUIRED_BAR_REGISTRATIONS]
  const check = (d, r, exists = () => true) => validateBarTestInventory({ discovered: d, registered: r, exists })
  assert.deepEqual(check(discovered, registered), [])
  assert.ok(check(discovered.slice(1), registered).some(f => f.startsWith('critical suite not discovered:')))
  assert.ok(check(discovered, registered.slice(1)).some(f => f.startsWith('critical suite not registered:')))
  assert.ok(check(discovered, [...registered, discovered[0]]).some(f => f.startsWith('duplicate suite:')))
  assert.ok(check(discovered, [...registered, '../outside.test.mjs']).some(f => f.startsWith('unsafe suite path:')))
  assert.ok(check(discovered, registered, () => false).some(f => f.startsWith('suite file missing:')))
})

test('restaurant keep-going collects later failures without declaring success', () => {
  let count = 0
  assert.equal(runRestaurantSuite({ files:['restaurant-a.test.mjs','restaurant-b.test.mjs'], keepGoing:true, log, run:()=>({status:++count}) }),1)
  assert.equal(count,2)
})
test('Restaurant suite filter must select only a file discovered by the maintained release gate', () => {
  const discovered = discoverRestaurantSuites()
  assert.ok(discovered.includes('restaurant-accounting-remediation-regressions.test.mjs'))
  assert.deepEqual(selectRestaurantSuites(discovered, 'restaurant-accounting-remediation-regressions.test.mjs'), ['restaurant-accounting-remediation-regressions.test.mjs'])
  assert.throws(() => selectRestaurantSuites(discovered, '../accounting-remediation-regressions.test.mjs'), /not found by maintained discovery/)
})
test('restaurant default remains fail-fast and an empty suite fails', () => {
  let count = 0
  assert.equal(runRestaurantSuite({ files:['restaurant-a.test.mjs','restaurant-b.test.mjs'], log, run:()=>{count++;return {status:2}} }),2)
  assert.equal(count,1)
  assert.equal(runRestaurantSuite({files:[],log}),1)
})

test('Bar discovery includes every matching test, not only the historical handpicked list', () => {
  assert.deepEqual(collectBarTests(['notes.md','bar-cash-scroll.test.mjs','bar-cashier-boot-context.test.mjs','bar-future-feature.test.mjs','restaurant-other.test.mjs','run-bar-suite.mjs']), [
    'bar-cash-scroll.test.mjs','bar-cashier-boot-context.test.mjs','bar-future-feature.test.mjs'
  ])
})
test('child process status keeps success zero and rejects missing/crashed status', () => {
  assert.equal(childProcessExitCode({status:0}),0)
  assert.equal(childProcessExitCode({status:2}),2)
  assert.equal(childProcessExitCode({status:null}),1)
  assert.equal(childProcessExitCode({error:new Error('spawn failed')}),1)
})
test('Bar gate invokes Node tests without a shell and propagates failure', () => {
  const invocations = []
  const exit = runBarSuite({ files:['bar-example.test.mjs'], log, run:(...args) => {
    invocations.push(args)
    return {status: invocations.length === 1 ? 0 : 3}
  } })
  assert.equal(exit,3)
  assert.match(invocations[0][1][0], /check-test-inventory\.mjs$/)
  const invocation = invocations[1]
  assert.equal(invocation[0],process.execPath)
  assert.equal(invocation[1][0],'--test')
  assert.equal(invocation[2].shell,false)
  assert.equal(invocation[1][1],`--test-concurrency=${BAR_TEST_WORKERS}`)
  assert.match(invocation[1][2],/bar-example\.test\.mjs$/)
})

test('Bar worker override is bounded and supports serial execution', () => {
  const run = (workers) => spawnSync(process.execPath, ['--input-type=module', '-e',
    "import { BAR_TEST_WORKERS } from './tests/run-bar-suite.mjs'; console.log(BAR_TEST_WORKERS)"],
  { encoding: 'utf8', env: { ...process.env, BAR_TEST_WORKERS: workers }, shell: false })
  const serial = run('1')
  assert.equal(serial.status, 0, serial.stderr)
  assert.equal(serial.stdout.trim(), '1')
  const invalid = run('5')
  assert.notEqual(invalid.status, 0)
  assert.match(invalid.stderr, /BAR_TEST_WORKERS must be an integer from 1 to 4/)
})

test('Bar gate runs every bounded shard after a failure and returns failure', () => {
  const files = Array.from({ length: BAR_TEST_SHARD_SIZE * 2 + 1 }, (_, index) => `bar-${index}.test.mjs`)
  assert.deepEqual(createBarTestShards(files).map(shard => shard.length), [BAR_TEST_SHARD_SIZE, BAR_TEST_SHARD_SIZE, 1])
  const calls = []
  const code = runBarSuite({ files, log, run: (...args) => {
    calls.push(args)
    return { status: calls.length === 2 ? 7 : 0 }
  } })
  assert.equal(code, 7)
  assert.equal(calls.length, 4)
  assert.deepEqual(calls.slice(1).flatMap(call => call[1].slice(2)).map(file => file.split(/[\\/]/).at(-1)), files)
  assert.ok(calls.slice(1).every(call => call[2].shell === false))
})
test('Bar gate cannot silently succeed when no test files exist', () => {
  assert.equal(runBarSuite({files:[],log,run:()=>{throw new Error('must not run')}}),1)
})
test('SQLSTATE rejection checks require the intended error code', async () => {
  await rejectsSqlState(async()=>{throw Object.assign(new Error('permission denied'),{code:'42501'})},'42501')
  await assert.rejects(()=>rejectsSqlState(async()=>{throw Object.assign(new Error('bad column'),{code:'42703'})},'42501'),{code:'ERR_ASSERTION'})
  await assert.rejects(()=>rejectsSqlState(async()=>{throw new Error('unrelated connection error')},'42501'),{code:'ERR_ASSERTION'})
})
