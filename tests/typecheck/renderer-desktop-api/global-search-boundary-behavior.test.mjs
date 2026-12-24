import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  adaptSearchResults, groupSearchResults, initialHighlightIndex,
  moveHighlight, routeActionForResult
} from '../../../src/renderer/src/components/command-central/searchAdapter.js'
import {
  commandCentralSearchErrorMessage, commandCentralSearchRequestKey
} from '../../../src/renderer/src/components/command-central/searchScope.js'

// The old JSX expression snapshot predates the scoped read and typed adapter.
// Exercise their actual public contracts and check that the panel uses them.
test('SQL search rows preserve display, grouping and exact record navigation', () => {
  const rows = [
    { type: 'lodge', id: 'lodge-1', title: 'Metsi Lodge', subtitle: null, icon: 'Home' },
    { type: 'ticket', id: 'ticket-1', title: 'Late check-in', subtitle: 'high — open', icon: 'LifeBuoy' },
    { type: 'license', id: 'license-1', title: 'Licence', subtitle: 'Metsi Lodge' },
    { type: 'ticket', id: 'ticket-2', title: 'Second ticket' }
  ]
  const { results, dropped } = adaptSearchResults(rows, 'TICKET-1')
  assert.equal(dropped, 0)
  assert.deepEqual(results.map(r => r.entityId), ['ticket-1', 'lodge-1', 'license-1', 'ticket-2'])
  assert.equal(results[0].title, 'Late check-in')
  assert.equal(results[0].subtitle, 'high — open')
  assert.equal(results[1].subtitle, '')
  assert.equal(results[1].companyId, 'lodge-1')
  assert.equal(results[2].companyId, null)
  assert.equal(results[2].productId, null)
  assert.deepEqual(routeActionForResult(results[0]), {
    type: 'OPEN_RECORD', recordType: 'ticket', recordId: 'ticket-1',
    companyId: null, area: 'client-desk', view: 'support'
  })
  assert.deepEqual(groupSearchResults(results).map(g => [g.entityType, g.items.map(r => r.entityId)]), [
    ['ticket', ['ticket-1', 'ticket-2']], ['company', ['lodge-1']], ['license', ['license-1']]
  ])
  assert.equal(initialHighlightIndex(results, 'ticket-1'), 0)
  assert.equal(initialHighlightIndex(results, 'Metsi'), -1)
  assert.equal(moveHighlight(-1, -1, results.length), results.length - 1)
})

test('malformed responses and unrecognized or inherited types cannot open records', () => {
  for (const value of [null, undefined, {}, 0, false, '', 'truthy', { length: 1 }]) {
    assert.deepEqual(adaptSearchResults(value), { results: [], dropped: 0 })
  }
  const rows = [
    null, 7, [], { type: 'lodge' }, { type: 'ticket', id: {} },
    { type: {}, id: 'ticket-1' }, { type: 'unknown', id: 'x' },
    ...['__proto__', 'constructor', 'toString'].map(type => ({ type, id: 'x' }))
  ]
  assert.deepEqual(adaptSearchResults(rows), { results: [], dropped: rows.length })
  const { results } = adaptSearchResults([{ type: 'ticket', id: 't', title: { raw: 'title' }, subtitle: 23 }])
  assert.equal(results[0].title, 't')
  assert.equal(results[0].subtitle, '')
  assert.equal(results[0].companyId, null)
  assert.equal(routeActionForResult(null), null)
})

test('search errors and query scope fail closed without losing serialized messages', () => {
  assert.equal(commandCentralSearchErrorMessage(new Error('unavailable')), 'unavailable')
  assert.equal(commandCentralSearchErrorMessage({ message: 'serialized failure' }), 'serialized failure')
  for (const value of [{ message: 7 }, { message: {} }, new Error(''), 'failure', null, undefined]) {
    assert.equal(commandCentralSearchErrorMessage(value), 'Search failed')
  }
  assert.equal(commandCentralSearchRequestKey('operator-a', 'ab', 'ab'), '["operator-a","ab"]')
  assert.equal(commandCentralSearchRequestKey('operator-a', 'abc', 'ab'), null)
  assert.equal(commandCentralSearchRequestKey(null, 'ab', 'ab'), null)
  assert.notEqual(commandCentralSearchRequestKey('operator-a', 'ab', 'ab'), commandCentralSearchRequestKey('operator-b', 'ab', 'ab'))
})

test('GlobalSearch uses the scoped read, typed results, error handler and grouping', () => {
  const source = readFileSync(new URL('../../../src/renderer/src/components/GlobalSearch.jsx', import.meta.url), 'utf8')
  for (const expression of [
    'useScopedRead(', 'commandCentralSearchRequestKey(operatorScope, query, debouncedQuery)',
    'adaptSearchResults(responseView?.results, q)', 'commandCentralSearchErrorMessage(e)',
    'groupSearchResults(results)', 'key={operatorScope}'
  ]) assert.ok(source.includes(expression), `Missing search boundary wiring: ${expression}`)
})
