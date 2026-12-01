import assert from 'node:assert/strict'
import test from 'node:test'

import { isFinancialSyncItem } from '../src/shared/syncQueue.js'

test('Day Use create, update and delete operations are treated as financial sync risk', () => {
  for (const operation of ['add_pool_day_use', 'update_pool_day_use', 'delete_pool_day_use']) {
    assert.equal(isFinancialSyncItem({ type: 'rpc', table: operation }), true, operation)
  }
})
