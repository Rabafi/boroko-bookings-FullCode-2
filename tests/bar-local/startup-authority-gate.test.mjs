import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', '..', 'src', 'main', 'index.js'), 'utf8')
const workspace = readFileSync(join(here, '..', '..', 'src', 'main', 'workspaceHost.js'), 'utf8')
const localRuntime = readFileSync(join(here, '..', '..', 'src', 'main', 'bar-local', 'electronRuntime.js'), 'utf8')

const registrationAt = source.indexOf('barLocalRuntime = registerBarLocalIpc({')
const initDatabaseAt = source.indexOf('await db.initDatabase()')
const startupErrorAt = source.indexOf('if (barLocalStartupError !== null) {')
const localGateAt = source.indexOf('if (hostManagedWorkspaces) {')

function branchSource(startAt) {
  assert.notEqual(startAt, -1, 'startup branch marker is missing')
  const nextProductBranch = source.indexOf('// Lodge/Hotel builds have no local Bar workspace', startAt)
  assert.notEqual(nextProductBranch, -1, 'non-Bar startup marker is missing after workspace branch')
  return source.slice(startAt, nextProductBranch)
}

test('Modern startup loads the committed authority profile before cloud database initialization', () => {
  assert.match(source, /import \{ WorkspaceHost \} from '\.\/workspaceHost\.js'/)
  assert.match(workspace, /export const WORKSPACE_STATES/)
  assert.notEqual(registrationAt, -1, 'local Bar runtime registration is missing')
  assert.notEqual(initDatabaseAt, -1, 'cloud database initialization is missing')
  assert.ok(registrationAt < localGateAt, 'Bar workspace authority must be registered before the chooser opens')
  assert.ok(localGateAt < initDatabaseAt, 'Bar must keep cloud initialization behind an explicit Restaurant selection')
  assert.match(source, /workspaceHost: hostManagedWorkspaces \? workspaceHost : null/)
  assert.match(localRuntime, /this\.training = process\.argv\.includes\('--bar-training'\)/)
  assert.match(localRuntime, /isDedicatedLocalBarWorkspaceArgv\(process\.argv\)/)
})

test('bar_local authority skips cloud database and background startup work', () => {
  assert.notEqual(localGateAt, -1, 'Hospitality POS chooser gate is missing')
  assert.ok(localGateAt < initDatabaseAt, 'Bar must return from its chooser before cloud database initialization')

  const branch = branchSource(localGateAt)
  assert.match(branch, /createWindow\(\)/, 'the original Hospitality POS window must start')
  assert.match(branch, /return\b/, 'the chooser must stop before the cloud startup path')
  assert.doesNotMatch(branch, /initializeCloudWorkspace\(\)/, 'the chooser must not initialize the Restaurant database')
})

test('an unavailable committed local profile fails closed before cloud initialization', () => {
  assert.notEqual(startupErrorAt, -1, 'startup profile failure branch is missing')
  assert.ok(startupErrorAt < initDatabaseAt, 'profile failure must be handled before db.initDatabase()')

  const branch = branchSource(startupErrorAt)
  assert.match(branch, /dialog\.showErrorBox\(/, 'failure must surface an actionable UI error')
  assert.match(branch, /app\.quit\(\)/, 'failure must stop the application')
  assert.match(branch, /return\b/, 'failure must not continue into cloud startup')
  assert.doesNotMatch(branch, /db\.initDatabase\(\)/, 'failure must not initialize the cloud database')
})

test('authority selection is the committed profile mode, not internet reachability', () => {
  assert.notEqual(localGateAt, -1, 'bar_local startup gate is missing')
  assert.match(source, /if \(target === 'cloud'\) await startCloudWorkspace\(\)/)
  assert.match(workspace, /local_bar/)
  const gateLine = source.slice(localGateAt, source.indexOf('\n', localGateAt))
  assert.doesNotMatch(gateLine, /online|offline|fetch|navigator|net\.|isOnline/i)
})

test('startup shows progress without implying an internet prerequisite and bounds authority discovery', () => {
  assert.match(source, /Starting the application\./)
  assert.doesNotMatch(source, /Checking internet connection and online database access/)
  const app = readFileSync(join(here, '..', '..', 'src', 'renderer', 'src', 'App.jsx'), 'utf8')
  assert.match(app, /The local Bar check took too long\. Try opening the Bar again\./)
  assert.match(app, /12000\)/)
  assert.match(app, /role="status" aria-live="polite" className="flex min-h-screen/)
  assert.match(app, /Starting the application…/)
  assert.match(app, /Try opening the Bar again/)
})

test('committed pairing recovery does not invite setup or reuse of the pairing code', () => {
  const app = readFileSync(join(here, '..', '..', 'src', 'renderer', 'src', 'App.jsx'), 'utf8')
  const joinHandler = app.slice(app.indexOf('const joinAuthority ='), app.indexOf('return (', app.indexOf('const joinAuthority =')))
  assert.ok(joinHandler.indexOf("setCommittedSetup({ staffId: '', paired: true })") >= 0)
  assert.ok(joinHandler.indexOf("setCommittedSetup({ staffId: '', paired: true })") < joinHandler.indexOf('getStatus()'))
  assert.match(app, /Pairing was committed. Do not reuse the pairing code/ )
  assert.match(app, /This till was paired. Sign in with your staff ID and PIN/ )
  assert.match(app, /!committedSetup && !unavailable/ )
})
