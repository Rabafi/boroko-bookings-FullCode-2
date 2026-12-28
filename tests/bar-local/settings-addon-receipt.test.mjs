import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { transformSync } from 'esbuild'
import { LOCAL_BAR_ADDON_CATALOG } from '../../src/renderer/src/utils/barOwnerAddonPreferences.js'
import { HPOS_LOCAL_RECOVERY_ROUTE } from '../../src/renderer/src/components/hospitality-pos/bar-local/hposRecoveryRoutes.js'

const settings = readFileSync('src/renderer/src/components/Settings.jsx', 'utf8')
const toggles = readFileSync('src/renderer/src/components/BarTrialAddonToggles.jsx', 'utf8')

test('local Settings uses named commissioned add-ons and the local recovery route', () => {
  assert.deepEqual(LOCAL_BAR_ADDON_CATALOG.map((addon) => addon.addonKey),
    ['bar_stock_purchasing_pro', 'bar_accounting_workforce'])
  assert.match(settings, /ownedAddons\.map\(\(addon\) =>/)
  assert.match(settings, /navigate\(HPOS_LOCAL_RECOVERY_ROUTE\)/)
  assert.equal(HPOS_LOCAL_RECOVERY_ROUTE, '/hpos/system-health?tab=recovery')
  assert.match(toggles, /settings\.manage|canChangeOwnerAddonPreferences/)
  assert.doesNotMatch(toggles, /response\.error\?\.message|error\?\.message/)
})

test('receipt settings stay section scoped, owner gated and do not display raw errors', () => {
  const local = settings.slice(settings.indexOf('function LocalBarSettings()'))
  assert.match(local, /canManageReceiptEmail = isOwner && canManageCashModel/)
  assert.match(local, /canManageReceiptEmail \? window\.api\?\.barLocal\?\.receiptEmailConfigStatus/)
  assert.match(local, /canManageReceiptEmail \? <form onSubmit=\{saveEmail\}/)
  assert.match(local, /activeTab === 'general' && emailState === 'unavailable' && !emailDraftTouched/)
  assert.match(local, /emailRequestRef\.current !== request/)
  assert.doesNotMatch(local, /emailStatus\?\.reason/)
  assert.match(local, /password: ''/)
  for (const source of [settings, toggles]) assert.doesNotThrow(() => transformSync(source, { loader: 'jsx' }))
})
