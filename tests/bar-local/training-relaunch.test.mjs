import test from 'node:test'
import assert from 'node:assert/strict'
import { trainingRelaunchArgs } from '../../src/main/bar-local/trainingRelaunch.js'

test('Practice relaunch always preserves the isolated mode and existing launch arguments', () => {
  assert.deepEqual(trainingRelaunchArgs(['pos.exe', '--bar-training', '--disable-gpu', '--bar-fixture-token=one']),
    ['--disable-gpu', '--bar-fixture-token=one', '--bar-training'])
  assert.deepEqual(trainingRelaunchArgs(['electron.exe', 'app-path', '--bar-training', '--bar-training']),
    ['app-path', '--bar-training'])
  assert.deepEqual(trainingRelaunchArgs(['pos.exe']), ['--bar-training'])
})
