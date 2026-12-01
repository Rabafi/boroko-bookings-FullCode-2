import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { retireRestoreDrillDirectory } from '../dist/operations/restoreDrill.js'

test('restore drill cleanup preserves an uncertain or running cluster and removes only a stopped drill', async (t) => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'bar-drill-cleanup-'))
  t.after(() => rmSync(fixture, { recursive: true, force: true }))
  const drills = path.join(fixture, 'drills')
  const root = path.join(drills, 'drill-fixture')
  const dataDir = path.join(root, 'cluster')
  mkdirSync(dataDir, { recursive: true })

  await assert.rejects(retireRestoreDrillDirectory({ drillRoot: drills, dataDir, startAttempted: true, clusterStopped: false }), { code: 'RESTORE_DRILL_CLEANUP_UNCERTAIN' })
  assert.equal(existsSync(dataDir), true)
  writeFileSync(path.join(dataDir, 'postmaster.pid'), 'fixture')
  await assert.rejects(retireRestoreDrillDirectory({ drillRoot: drills, dataDir, startAttempted: true, clusterStopped: true }), { code: 'RESTORE_DRILL_CLEANUP_UNCERTAIN' })
  assert.equal(existsSync(dataDir), true)
  rmSync(path.join(dataDir, 'postmaster.pid'))

  const unrelated = path.join(fixture, 'unrelated', 'drill-not-owned', 'cluster')
  mkdirSync(unrelated, { recursive: true })
  await assert.rejects(retireRestoreDrillDirectory({ drillRoot: drills, dataDir: unrelated, startAttempted: false, clusterStopped: false }), { code: 'RESTORE_DRILL_CLEANUP_UNCERTAIN' })
  assert.equal(existsSync(unrelated), true)

  await retireRestoreDrillDirectory({ drillRoot: drills, dataDir, startAttempted: true, clusterStopped: true })
  assert.equal(existsSync(root), false)
  assert.equal(existsSync(unrelated), true)
})
