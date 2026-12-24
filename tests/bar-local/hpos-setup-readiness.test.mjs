import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildReadyToTradeRows, countVerifiedSellableProducts, parseBarLocalSetupReadiness } from '../../src/renderer/src/components/hospitality-pos/bar-local/hposSetupReadiness.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const page = readFileSync(join(root, 'src/renderer/src/components/hospitality-pos/HposSetupReadiness.jsx'), 'utf8')

const base = {
  ready: true,
  blockers: [],
  authority_epoch: 2,
  authority_id: 'authority-1',
  business_id: 'business-1',
  outlet_id: 'outlet-1',
  schema_version: '0093',
  commit_sequence: 12,
  cloud_export: 'integration_disabled',
}

test('local readiness parser accepts only the service core-gate contract', () => {
  const result = parseBarLocalSetupReadiness(base)
  assert.equal(result.readiness.ready, true)
  assert.deepEqual(result.blockers, [])
  assert.throws(() => parseBarLocalSetupReadiness({ ...base, ready: false }), /inconsistent/)
  assert.throws(() => parseBarLocalSetupReadiness({ ...base, cloud_export: 'enabled' }), /inconsistent/)
  assert.throws(() => parseBarLocalSetupReadiness({ ...base, blockers: [''] }), /incomplete/)
})

test('local blockers link to the original corrective pages and unknown states stay blocked', () => {
  const result = parseBarLocalSetupReadiness({ ...base, ready: false, blockers: ['empty_catalogue', 'no_active_staff', 'new_blocker'] })
  assert.deepEqual(result.blockers.map(({ code, route }) => [code, route]), [
    ['empty_catalogue', '/hpos/menu'],
    ['no_active_staff', '/staff'],
    ['new_blocker', '/hpos/system-health'],
  ])
  assert.match(result.blockers[2].label, /new blocker/)
  assert.equal(result.readiness.ready, false)
})

test('original setup page uses the local readiness bridge and skips cloud setup/hardware IPC', () => {
  const localBranch = page.slice(page.indexOf('if (localAuthority) {'), page.indexOf('const [status, hardware]'))
  assert.match(localBranch, /barLocal\?\.refreshReadiness\?\./)
  assert.match(localBranch, /parseBarLocalSetupReadiness/)
  assert.doesNotMatch(localBranch, /window\.api\?\.pos/)
  assert.match(page, /localAuthority \? \(/)
  assert.match(page, /Core service gates pass/)
  assert.match(page, /does not confirm full venue setup or hardware readiness/)
})

test('unverified readiness never passes service gates while loading or after a failed read', () => {
  for (const loadError of [null, 'Service unavailable']) {
    const rows = buildReadyToTradeRows({ readiness: null, loadError, canTrade: true })
    for (const key of ['local_database_unavailable', 'authority_not_commissioned', 'authority_read_only',
      'durable_storage_settings_required', 'authority_fenced']) {
      const row = rows.find(item => item.key === key)
      assert.equal(row.state, 'unknown', key)
      assert.equal(row.evidenceAt, null, key)
    }
    assert.equal(rows.find(item => item.key === 'trading_permission').state, 'pass')
    assert.equal(rows.find(item => item.key === 'sellable_product').state, 'unknown')
  }
})

test('paid Basic has no accounting gate unless the local service reports that blocker', () => {
  const basic = buildReadyToTradeRows({ readiness: base, canTrade: true, sellableProductCount: 1 })
  assert.equal(basic.some(item => item.key === 'accounting_chart_incomplete'), false)
  const blocked = buildReadyToTradeRows({ readiness: { ...base, ready: false, blockers: ['accounting_chart_incomplete'] } })
  const chart = blocked.find(item => item.key === 'accounting_chart_incomplete')
  assert.equal(chart.state, 'blocked')
  assert.equal(chart.nextAction.route, '/restaurant/chart-of-accounts')
})

test('service blockers take precedence over conflicting catalogue evidence and unknown blockers remain visible', () => {
  const rows = buildReadyToTradeRows({ readiness: { ...base, ready: false,
    blockers: ['empty_catalogue', 'no_active_staff', 'future_service_blocker'] }, sellableProductCount: 5 })
  assert.equal(rows.find(item => item.key === 'empty_catalogue').state, 'blocked')
  assert.equal(rows.find(item => item.key === 'no_active_staff').state, 'blocked')
  assert.equal(rows.find(item => item.key === 'future_service_blocker').state, 'blocked')
  assert.equal(rows.some(item => item.key === 'sellable_product' && item.state === 'pass'), false)
  for (const count of [NaN, -1, 1.5]) {
    assert.equal(buildReadyToTradeRows({ readiness: base, sellableProductCount: count })
      .find(item => item.key === 'sellable_product').state, 'unknown')
  }
})

test('sellable count uses outlet availability and exact direct-stock quantities', () => {
  const product = { product_id: '12345678-1234-4234-8234-123456789012', product_active: true,
    available: true, price: '12.00', track_stock: true, has_recipe: false,
    inventory_item_id: '12345678-1234-4234-8234-123456789013', stock_quantity: '1.000000', depletion_qty: '0.500000' }
  assert.equal(countVerifiedSellableProducts([product]), 1)
  assert.equal(countVerifiedSellableProducts([{ ...product, available: false }]), 0)
  assert.equal(countVerifiedSellableProducts([{ ...product, stock_quantity: '0.499999' }]), 0)
  assert.equal(countVerifiedSellableProducts([{ ...product, product_active: false }]), 0)
  assert.equal(countVerifiedSellableProducts([{ ...product, price: '0.00' }]), 0)
  assert.equal(countVerifiedSellableProducts([{ ...product, stock_quantity: null }]), null)
  assert.equal(countVerifiedSellableProducts([{ ...product, available: undefined }]), null)
  assert.equal(countVerifiedSellableProducts([{ ...product, has_recipe: true }]), null)
  assert.equal(countVerifiedSellableProducts([{ ...product, track_stock: false, inventory_item_id: null }]), 1)
  assert.equal(countVerifiedSellableProducts([product, { ...product, has_recipe: true }]), 1)
  assert.match(page, /sellableProductCount: countVerifiedSellableProducts\(menu\)/)
})
