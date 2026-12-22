import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { COMMANDS, QUERIES, validateEnvelope } from '@tsa-bonno/bar-contracts'
import { ALLOWED_COMMANDS as modernCommands, ALLOWED_QUERIES as modernQueries } from '../../src/main/bar-local/client.js'
import { ALLOWED_COMMANDS as legacyCommands, ALLOWED_QUERIES as legacyQueries } from '../../legacy-pos/src/main/bar-local/client.js'
import { canChangeOwnerAddonPreferences, deriveLocalBarAddonLists, OWNER_ADDON_KEYS, ownerAddonDisplayEnabled,
  ownerAddonEnabled, readOwnerAddonPreferences } from '../../src/renderer/src/utils/barOwnerAddonPreferences.js'

test('owner preference reads require complete, exact signed-in scope and known keys', () => {
  const scope = { businessId: 'business', outletId: 'outlet', actorId: 'actor', deviceId: 'device' }
  const result = { complete: true, scope: { business_id: 'business', outlet_id: 'outlet', actor_staff_id: 'actor', device_id: 'device' },
    data: { business_id: 'business', preferences: OWNER_ADDON_KEYS.map((addon_key) => ({ addon_key, enabled: true, version: 0 })) } }
  const values = readOwnerAddonPreferences(result, scope)
  assert.equal(ownerAddonEnabled(values, OWNER_ADDON_KEYS[0]), true)
  assert.equal(ownerAddonEnabled(values, 'bar_growth_multi_outlet'), false)
  for (const changed of [{ complete: false }, { scope: { ...result.scope, device_id: 'other' } },
    { data: { ...result.data, business_id: 'other' } },
    { data: { ...result.data, preferences: [result.data.preferences[0], result.data.preferences[0]] } }]) {
    assert.equal(readOwnerAddonPreferences({ ...result, ...changed }, scope), null)
  }
  assert.equal(ownerAddonEnabled(null, OWNER_ADDON_KEYS[0]), false)
})

test('owner switch is registered on both clients and rejects deferred or malformed choices', () => {
  assert.ok(COMMANDS['owner.addon.set'])
  assert.ok(QUERIES['owner.addon_preferences'])
  for (const commands of [modernCommands, legacyCommands]) assert.ok(commands.has('owner.addon.set'))
  for (const queries of [modernQueries, legacyQueries]) assert.ok(queries.has('owner.addon_preferences'))
  const envelope = (payload) => ({ contract_version: 1, operation_id: randomUUID(), command: 'owner.addon.set',
    authority_id: randomUUID(), authority_epoch: 1, business_id: randomUUID(), outlet_id: randomUUID(), device_id: randomUUID(), payload })
  assert.equal(validateEnvelope(envelope({ addon_key: OWNER_ADDON_KEYS[0], enabled: false, expected_version: 0 })).payload.enabled, false)
  for (const payload of [{ addon_key: 'bar_growth_multi_outlet', enabled: true, expected_version: 0 },
    { addon_key: OWNER_ADDON_KEYS[0], enabled: 'true', expected_version: 0 },
    { addon_key: OWNER_ADDON_KEYS[0], enabled: true, expected_version: -1 }]) {
    assert.throws(() => validateEnvelope(envelope(payload)))
  }
})

test('local Bar trial and signed access expose only commissioned bundle keys', () => {
  const [stock, accounting] = OWNER_ADDON_KEYS
  const options = { trialActive: true, enabledKeys: new Set(['bar_growth_multi_outlet']), preferenceEnabled: () => true }
  assert.deepEqual(deriveLocalBarAddonLists(options), {
    ownedAddons: [stock, accounting], enterpriseAddons: [stock, accounting]
  })
  const paid = deriveLocalBarAddonLists({ ...options, trialActive: false, enabledKeys: new Set([stock, 'bar_growth_multi_outlet']) })
  assert.deepEqual(paid, { ownedAddons: [stock], enterpriseAddons: [stock] })
  const featureOnly = deriveLocalBarAddonLists({ ...options, trialActive: false,
    enabledKeys: new Set(['inventory_advanced', 'stock_control', 'suppliers', 'purchasing', 'purchase_suggestions',
      'lots_expiry', 'recipes', 'prep', 'variance', 'wastage', 'stock_valuation', 'advanced_margin']) })
  assert.deepEqual(featureOnly, { ownedAddons: [], enterpriseAddons: [] })
  const stockOff = deriveLocalBarAddonLists({ ...options, preferenceEnabled: key => key !== stock })
  assert.deepEqual(stockOff, { ownedAddons: [stock, accounting], enterpriseAddons: [] })
})

test('switch permission matches local owner capability and verified access', () => {
  const owner = { role: 'owner', businessId: 'bar', actorId: 'owner', capabilities: { 'settings.manage': true }, entitlementStatus: 'verified' }
  assert.equal(canChangeOwnerAddonPreferences(owner), true)
  for (const change of [{ role: 'manager' }, { businessId: '' }, { actorId: '' },
    { capabilities: {} }, { entitlementStatus: 'expired' }, { entitlementStatus: 'unverified' }]) {
    assert.equal(canChangeOwnerAddonPreferences({ ...owner, ...change }), false)
  }
})

test('a saved Bar-wide choice supersedes a stale till-only preference', () => {
  const key = OWNER_ADDON_KEYS[0]
  assert.equal(ownerAddonDisplayEnabled({ [key]: { enabled: true, version: 0 } }, key, false), false)
  assert.equal(ownerAddonDisplayEnabled({ [key]: { enabled: true, version: 2 } }, key, false), true)
  assert.equal(ownerAddonDisplayEnabled({ [key]: { enabled: false, version: 3 } }, key, true), false)
  assert.equal(ownerAddonDisplayEnabled(null, key, true), false)
  assert.equal(ownerAddonDisplayEnabled({ 'bar_growth_multi_outlet': { enabled: true, version: 2 } }, 'bar_growth_multi_outlet', true), false)
})
