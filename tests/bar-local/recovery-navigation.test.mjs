import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { getHposMoreItems } from '../../src/shared/barModeProfile.js'
import { HPOS_LOCAL_RECOVERY_ROUTE, withLocalBarRecoveryItems } from '../../src/renderer/src/components/hospitality-pos/bar-local/hposRecoveryRoutes.js'

test('local Bar data navigation resolves to the scoped recovery tab with backup permission', () => {
  const original = getHposMoreItems(true)
  const local = withLocalBarRecoveryItems(original, true)
  const recovery = local.filter(item => item.route === HPOS_LOCAL_RECOVERY_ROUTE)
  assert.equal(recovery.length, 1)
  assert.equal(recovery[0].capability, 'backup.manage')
  assert.equal(recovery[0].label, 'Backups & recovery')
  assert.equal(local.some(item => item.route === '/data-management'), false)
  assert.equal(original.some(item => item.route === '/data-management'), true)
  assert.equal(withLocalBarRecoveryItems(original, false), original)
  const restaurant = getHposMoreItems(false)
  assert.equal(withLocalBarRecoveryItems(restaurant, false), restaurant)
  assert.equal(restaurant.some(item => item.route === '/data-management'), true)
})

test('local legacy data links redirect and setup opens the same recovery route', async () => {
  const base = new URL('../../src/renderer/src/components/hospitality-pos/', import.meta.url)
  const shell = await readFile(new URL('LocalBarHposShell.jsx', base), 'utf8')
  const setup = await readFile(new URL('HposSetupReadiness.jsx', base), 'utf8')
  assert.match(shell, /path="data-management" element={<Navigate to={HPOS_LOCAL_RECOVERY_ROUTE} replace \/>}/)
  assert.match(setup, /navigate\(HPOS_LOCAL_RECOVERY_ROUTE\)/)
})
