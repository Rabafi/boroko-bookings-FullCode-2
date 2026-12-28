// Retire only the two explicitly reviewed, completed synthetic test clusters.
// No paths, process termination, or discovery are accepted from the caller.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, realpath, rm, statfs, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertHistoricalFixture, assertStoppedFixturePath } from './lib/isolated-fixture-retirement.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const pgBin = path.join(root, 'services/bar-local/.local/pg17runtime/pgsql/bin')
const pgCtlHash = '4343536036689feb178461c559cc71c1003d11d9a7b9191ddd13e1fb835481f4'
const common = {
  'service-build.log': '161dfa60735d309c1d34b4f318c910cac1d9b67965d9ed255c032a5aed7520f7',
  'start.log': 'ec8d6bc94dcbefe83ae6de3f0d5113de005642889d0b4931c918ea476c811a86',
  'stop.log': '7d3968610fbb6a2effc338aad3cda11506c13038234f580688bcdd485f932512'
}
const fixtures = {
  '2026-12-24T04-35-14-956Z-c74eac35': {
    port: 51553, database: 'bar_local_test_0dcadf966ff09614',
    treeHash: '8d9f0498ecea45ac058637f39420077ec8eae5493c54970b21ecbeeb654551d7',
    evidence: {
      ...common,
      'bootstrap.log': '235743848d88a7ab1c30cf87a176d88a75594cdb49ddbc64cf2b2e71540a6e32',
      'disk-preflight.json': '499e1d5cc3056598dff000459321ed6a8d447fa8a985fcc7163749536a7643fb',
      'identity.json': 'dfd1f2d1fbf73683d7592d19b398ea982319292824c307d95cee6fabff67419c',
      'initdb.log': '37c85c230e1dd81be88dcf225682ab8fb709ce85776c45f83b0de004360032ed',
      'results.json': '5e69ba8512d3b1d30a75be3bc0b475c36afdc771e664db0b8932cd1eeb90178e',
      'service-tests.log': 'eef375c4b44d94ae481959163720a8532717419b1b463e56bfb0e8d39bc716d7',
      'start-direct.log': '915d9bc3afe5019e59a84103103d74c661ba194b29ce48ec5a3d9a758cec1a7d',
      'target.json': 'fddc2be386dce24de7c7000c5c1a8fab2c1bbcc22cd2c2aba1e3f884b68a0506'
    }
  },
  '2026-12-24T04-49-42-606Z-7379b6f0': {
    port: 52428, database: 'bar_local_test_0e704f3e5116a1b4',
    treeHash: 'ce25468682afab6a12cbee5a9160d7e15a45b2dc1f5cba0f49e95e877445e123',
    evidence: {
      ...common,
      'bootstrap.log': '179933b1fdfc032174393f4e42b1071549dd3505d4bcd9cbb1d1cb0a1a1495cf',
      'disk-preflight.json': '43591db2114c255921277d71f3cab01c705fc44e7540cda37e847c553ffa0371',
      'identity.json': '42bc4ee01bc86838fcb571b03c517ec5e4d789b33b07e0df04a60570f5f83aa5',
      'initdb.log': '09108530e95ab885b2c7a19e594bba65d0d79e27873c9d559c7a8ae65b44e398',
      'results.json': 'd6659cd60436170b3cceca4ff05880d3aecbef846d54bb86328cc96faabe80bd',
      'service-tests.log': 'b258b6184733d4cd963f9f26cdfa0cdd0afa80de67797f3f21ab3d5eb390e300',
      'start-direct.log': '994d428d8c09550daa3f2e038a0f2ce7b2828ed0bf718fbe7b58da174bb2f4f1',
      'target.json': '1f716d01d2b0b02c808c9dea4c544c08c95f2f189d0c1f543ef4b54bcb2b9bc5'
    }
  }
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
async function freeBytes() {
  const s = await statfs(root, { bigint: true })
  return String(s.bavail * s.bsize)
}
async function main(args) {
  if (process.platform !== 'win32') throw new Error('Windows only.')
  const execute = args.length === 3 && args[0] === '--execute' && args[1] === '--confirm-run' && Object.hasOwn(fixtures, args[2])
  if (args.length && !execute) throw new Error('Use no arguments to verify, or --execute --confirm-run with an exact reviewed run ID.')
  const binary = path.join(pgBin, 'pg_ctl.exe')
  if ((await realpath(binary)).toLowerCase() !== binary.toLowerCase() || sha256(await readFile(binary)) !== pgCtlHash) {
    throw new Error('Unexpected pg_ctl binary.')
  }
  for (const run of execute ? [args[2]] : Object.keys(fixtures)) {
    const work = path.join(root, '.tmp/bar-isolated-tests', run), data = path.join(work, 'pg-data')
    const spec = { ...fixtures[run], pgBin }
    const checkStopped = () => {
      const status = spawnSync(binary, ['-D', data, 'status'], { encoding: 'utf8', windowsHide: true, timeout: 15000 })
      if (status.error || status.signal || status.status !== 3) throw new Error('Cluster not confirmed stopped.')
    }
    await assertHistoricalFixture({ work, data, spec, checkStopped })
    if (!execute) { console.log(JSON.stringify({ run, verified: true })); continue }
    await assertStoppedFixturePath({ work, data })
    checkStopped()
    const before = await freeBytes()
    const receipt = { run, data, database: spec.database, tree_sha256: spec.treeHash, evidence_sha256: spec.evidence,
      free_bytes_before: before, requested_at: new Date().toISOString(), reason: 'Completed failed synthetic run; evidence retained.' }
    await writeFile(path.join(work, 'retirement-intent.json'), JSON.stringify(receipt, null, 2), { flag: 'wx' })
    await rm(data, { recursive: true })
    const after = await freeBytes()
    await writeFile(path.join(work, 'retired-data.json'), JSON.stringify({ ...receipt, free_bytes_after: after, retired_at: new Date().toISOString() }, null, 2), { flag: 'wx' })
    console.log(JSON.stringify({ run, retired: data, free_bytes_before: before, free_bytes_after: after }))
  }
}
main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1 })
