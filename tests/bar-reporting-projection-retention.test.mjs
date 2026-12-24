import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

// F10/F17 projection persistence rules (reporting clients):
//  * retain the last VERIFIED projection, labelled with its evidence time,
//    when a refresh for the same scope fails;
//  * isolate purposes: a failed sales refresh does not clear operations
//    and vice versa (component wiring pinned by source contract below -
//    this repo has no jsdom renderer for the PWA component);
//  * clear / make inaccessible on account (session), scope (Bar/period)
//    and revocation changes;
//  * pin revocation to the confirmed server response.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const api = await import(pathToFileURL(path.join(root, 'manager-pwa/src/lib/barOwner.js')).href)

test('projection scope keys bind retention to one Bar and one period', () => {
  const a = api.projectionScopeKey({ key_id: 'bar-1', from: '2026-12-01', to: '2026-12-13' })
  const same = api.projectionScopeKey({ key_id: 'bar-1', from: '2026-12-01', to: '2026-12-13' })
  const otherBar = api.projectionScopeKey({ key_id: 'bar-2', from: '2026-12-01', to: '2026-12-13' })
  const otherPeriod = api.projectionScopeKey({ key_id: 'bar-1', from: '2026-11-01', to: '2026-12-13' })
  assert.equal(api.sameProjectionScope(a, same), true)
  assert.equal(api.sameProjectionScope(a, otherBar), false)
  assert.equal(api.sameProjectionScope(a, otherPeriod), false)
  assert.equal(api.sameProjectionScope('', ''), false, 'an empty scope retains nothing')
  assert.equal(api.sameProjectionScope(a, undefined), false)
})

test('verified-at label is pinned to receiver evidence timestamps', () => {
  assert.equal(
    api.projectionVerifiedAt({ received_at: '2026-12-13T08:00:00.000Z', last_ingested_at: '2026-12-13T07:00:00.000Z' }),
    '2026-12-13T08:00:00.000Z'
  )
  assert.equal(api.projectionVerifiedAt({ last_ingested_at: '2026-12-13T07:00:00.000Z' }), '2026-12-13T07:00:00.000Z')
  assert.equal(api.projectionVerifiedAt({ received_at: 'not-a-date' }), null)
  assert.equal(api.projectionVerifiedAt(null), null)
  assert.equal(api.projectionVerifiedAt('junk'), null)
})

test('PWA projection retains same-scope verified data on failure and clears on scope/session/revocation', () => {
  const component = readFileSync(path.join(root, 'manager-pwa/src/components/BarOwnerProjection.jsx'), 'utf8')
  // Retention is scope-checked through the tested helpers.
  assert.match(component, /sameProjectionScope\(retainedProjection\.current\.scopeKey, requestScopeKey\)/)
  assert.match(component, /if \(retainedProjection\.current && !retained\) clearProjection\(\)/)
  // Purpose isolation: each kind falls back to its own retained value.
  assert.match(component, /if \(retained\?\.sales\) \{/)
  assert.match(component, /if \(retained\?\.operations\) \{/)
  assert.match(component, /Showing the last verified sales report/)
  assert.match(component, /Showing the last verified stock and cash-up report/)
  // Session change clears; sign-out clears both projections (not sales only).
  // Clear before paint when the authenticated session changes.
  assert.match(component, /useLayoutEffect\(\(\) => \{ clearProjection\(\) \}, \[session\?\.token, clearProjection\]\)/)
  assert.match(component, /setSession\(null\); setBars\(\[\]\); setBarsLoaded\(false\); setSelectedKey\(''\)/)
  assert.match(component, /if \(erase\) \{ try \{ localStorage\.removeItem\(OWNER_VAULT_KEY\)/)
  const clearRegion = component.slice(component.indexOf('const clearProjection'), component.indexOf('const persistVault'))
  assert.match(clearRegion, /setSales\(null\)/)
  assert.match(clearRegion, /setOperations\(null\)/)
  assert.match(clearRegion, /setBriefingView\(null\)/)
  assert.match(component, /\(!barsLoaded \? restoredBar : null\)/)
  // Revocation is pinned to the confirmed response: clear before the
  // following Bar-list refresh, with a distinct message if that refresh fails.
  const revokeRegion = component.slice(component.indexOf('const revoke = async'), component.indexOf('const copyCode'))
  assert.ok(revokeRegion.indexOf('revocationConfirmed = true') > -1)
  assert.ok(revokeRegion.indexOf('clearProjection()') > revokeRegion.indexOf('revocationConfirmed = true'))
  assert.ok(revokeRegion.indexOf('clearProjection()') < revokeRegion.indexOf('await refreshBars'))
  assert.match(revokeRegion, /retained report has been hidden/)
})

test('desktop reporting setup retains the last verified status with a time label', () => {
  const component = readFileSync(path.join(root, 'src/renderer/src/components/hospitality-pos/LocalBarReportingSetup.jsx'), 'utf8')
  assert.match(component, /retainedStatus\.current = \{ status: view, verifiedAt:/)
  assert.match(component, /Showing the last verified reporting status from/)
  const catchRegion = component.slice(component.indexOf('} catch (cause) {'))
  assert.ok(catchRegion.indexOf('retainedStatus.current') > -1, 'refresh failure must consult the retained verified status')
  assert.ok(catchRegion.indexOf('setStatusStale(true)') > -1)
  assert.ok(catchRegion.indexOf('setStatus(null)') > catchRegion.indexOf('retainedStatus.current'),
    'the unavailable fallback may only clear status when nothing verified is retained')
})
