import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readChooserProfiles } from '../../src/main/bar-local/chooserEntry.js'

test('neutral chooser reads only safe profile-card fields and reports an unreadable registry', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bar-neutral-profile-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  assert.deepEqual(readChooserProfiles(root), { profiles: [], status: 'available' })
  writeFileSync(join(root, 'profiles.json'), JSON.stringify({ profiles: [{
    lodge_id: '11111111-1111-4111-8111-111111111111', label: 'Restaurant', status: 'ready',
    last_used_at: '2026-11-14', token: 'must-not-leave-main'
  }] }))
  const result = readChooserProfiles(root)
  assert.deepEqual(result, { profiles: [{ lodge_id: '11111111-1111-4111-8111-111111111111', label: 'Restaurant',
    status: 'ready', last_used_at: '2026-11-14', active: false }], status: 'available' })
  assert.doesNotMatch(JSON.stringify(result), /must-not-leave-main|token/)
  writeFileSync(join(root, 'profiles.json'), '{broken')
  assert.deepEqual(readChooserProfiles(root), { profiles: [], status: 'unavailable' })
})
