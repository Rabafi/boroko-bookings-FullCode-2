// Explicitly scoped to one completed failed synthetic run. No cluster discovery,
// process termination, or user-supplied filesystem paths are supported.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertHistoricalFixture, assertStoppedFixturePath } from './lib/isolated-fixture-retirement.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const run = '2026-12-22T16-08-27-302Z-044c759f'
const work = path.join(root, '.tmp', 'bar-isolated-tests', run)
const data = path.join(work, 'pg-data')
const pgBin = path.join(root, 'services/bar-local/.local/pg17runtime/pgsql/bin')
const spec = {
  port: 63343, database: 'bar_local_test_87fbf7d432861e11', pgBin,
  treeHash: 'a7ccbb0e5fb60f9e8ca7c45e9646d906e738f86610d849f86ca55b8971c7a1d4',
  pgCtlHash: '4343536036689feb178461c559cc71c1003d11d9a7b9191ddd13e1fb835481f4',
  evidence: {
    'bootstrap.log': 'c23deb59d18c3779822c204ed633ce834a9c939708f9eb84dfc6c6947ad190b5',
    'disk-preflight.json': 'fc75c675b06aeeeefad97cb5836b35f5c77a43bf2591428559d8e335b0678bf4',
    'identity.json': '1d6b06dbdd00021bba982d913615c2d7071e8d39c1a328216bf422ba4ee86e67',
    'initdb.log': 'cc492f9880265d65814e06c22dc6896bd9d1e87c2276fc5e6cc284482249a418',
    'results.json': 'e7ec1516d6a562d0daed0415e50c1cf884ab10715f49e1710af1be74e83e3235',
    'service-build.log': '161dfa60735d309c1d34b4f318c910cac1d9b67965d9ed255c032a5aed7520f7',
    'service-tests.log': '3f8a957cf692f1f9122cf0e91d45f793d87e465b71bbde00506715d59379536e',
    'start-direct.log': 'f675599937603f7344002138ccc8f1a69a2daa45c614dc85c0a13e047ebfebe3',
    'start.log': 'ec8d6bc94dcbefe83ae6de3f0d5113de005642889d0b4931c918ea476c811a86',
    'stop.log': '0539903af0119531c9e4f6b64adaaa98a65b16ca11980d8587b3ca7bb764ad7f',
    'target.json': '1ca941a19362e16a6bec33728e02272a320e2f9a1f98c8b0dd618cccdfc55e34'
  }
}

async function checkStopped() {
  if (process.platform !== 'win32') throw new Error('This historical fixture is Windows-only.')
  const binary = path.join(pgBin, 'pg_ctl.exe')
  if (path.resolve(await realpath(binary)).toLowerCase() !== path.resolve(binary).toLowerCase() ||
      createHash('sha256').update(await readFile(binary)).digest('hex') !== spec.pgCtlHash) {
    throw new Error('Unexpected pg_ctl binary.')
  }
  const status = spawnSync(binary, ['-D', data, 'status'], { encoding: 'utf8', windowsHide: true, timeout: 15000 })
  if (status.error || status.signal || status.status !== 3) throw new Error('pg_ctl did not confirm the exact cluster is stopped.')
}

async function main(args) {
  const execute = args.length === 3 && args[0] === '--execute' && args[1] === '--confirm-run' && args[2] === run
  if (args.length && !execute) throw new Error('Use no arguments to verify, or --execute --confirm-run with the exact run ID.')
  await assertHistoricalFixture({ work, data, spec, checkStopped })
  if (!execute) {
    console.log(`Verified stopped historical fixture ${run}. No files changed.`)
    return
  }
  await assertStoppedFixturePath({ work, data })
  await checkStopped()
  const receipt = { run, data, database: spec.database, tree_sha256: spec.treeHash, evidence_sha256: spec.evidence,
    requested_at: new Date().toISOString(), reason: 'Completed failed synthetic run; evidence retained.' }
  await writeFile(path.join(work, 'retirement-intent.json'), JSON.stringify(receipt, null, 2), { flag: 'wx' })
  await rm(data, { recursive: true })
  await writeFile(path.join(work, 'retired-data.json'), JSON.stringify({ ...receipt, retired_at: new Date().toISOString() }, null, 2), { flag: 'wx' })
  console.log(`Retired only ${data}; evidence retained at ${work}.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1 })
}
