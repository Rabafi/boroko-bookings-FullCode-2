import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_DAY_USE_RESOURCES,
  DEFAULT_DAY_USE_TEMPLATES,
  resolveDayUseResources,
  resolveDayUseTemplates
} from '../src/shared/dayUseConfig.js'

test('a fresh profile has no bundled Day Use service or resource catalogue', () => {
  assert.deepEqual(DEFAULT_DAY_USE_TEMPLATES, [])
  assert.deepEqual(DEFAULT_DAY_USE_RESOURCES, [])
  assert.deepEqual(resolveDayUseTemplates({}), [])
  assert.deepEqual(resolveDayUseResources({}), [])
})

test('saved tenant catalogue data remains available and is not replaced by empty defaults', () => {
  const template = { key: 'customer-activity', name: 'Customer Activity', capacity_per_slot: 8 }
  const resource = { key: 'customer-vehicle', name: 'Customer Vehicle', type: 'equipment' }
  assert.equal(resolveDayUseTemplates({ day_use_templates: [template] })[0].name, template.name)
  assert.equal(resolveDayUseResources({ day_use_resources: [resource] })[0].name, resource.name)
})
