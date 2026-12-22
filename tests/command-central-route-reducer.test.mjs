import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createInitialRouteState, legacySectionForRoute, reduceCcRoute
} from '../src/renderer/src/components/command-central/routeReducer.js'

test('aliases resolve canonically and unknown sections are ignored (CC03)', () => {
  assert.deepEqual(createInitialRouteState('cockpit').route, {
    area: 'dashboard', view: 'executive', recordType: null, recordId: null, companyId: null
  })
  const state = createInitialRouteState('companies')
  const next = reduceCcRoute(state, { type: 'NAVIGATE', section: 'no-such-place' })
  assert.equal(next, state, 'unknown destination leaves state untouched')
  assert.equal(legacySectionForRoute(next.route), 'companies')
})

test('open record pushes stack; back returns exactly; reset clears (CC03)', () => {
  let state = createInitialRouteState('companies')
  state = reduceCcRoute(state, { type: 'OPEN_RECORD', recordType: 'company', recordId: 'co-1' })
  assert.equal(state.route.recordId, 'co-1')
  assert.equal(state.route.companyId, 'co-1')
  state = reduceCcRoute(state, { type: 'BACK' })
  assert.equal(state.route.recordType, null)
  assert.equal(state.route.area, 'companies')
  assert.equal(state.stack.length, 0)
  const reset = reduceCcRoute(state, { type: 'RESET' })
  assert.equal(reset.route.area, 'dashboard')
  assert.equal(reset.stack.length, 0)
})

test('view changes do not push stack; stack is bounded', () => {
  let state = createInitialRouteState('licensing')
  state = reduceCcRoute(state, { type: 'CHANGE_VIEW', view: 'requests' })
  assert.equal(state.route.view, 'requests')
  assert.equal(state.stack.length, 0)
  for (let i = 0; i < 80; i += 1) {
    state = reduceCcRoute(state, { type: 'NAVIGATE', section: i % 2 ? 'companies' : 'licensing' })
  }
  assert.ok(state.stack.length <= 50)
})

test('legacy section mapping round-trips hub aliases', () => {
  assert.equal(legacySectionForRoute(createInitialRouteState('cockpit').route), 'cockpit')
  assert.equal(legacySectionForRoute(createInitialRouteState('subscription-requests').route), 'subscription-requests')
  assert.equal(legacySectionForRoute(createInitialRouteState('fleet').route), 'fleet')
  assert.equal(legacySectionForRoute(createInitialRouteState('tools').route), 'search')
})

test('reselecting a destination or record does not create a Back loop', () => {
  const home = createInitialRouteState('companies')
  assert.equal(reduceCcRoute(home, { type: 'NAVIGATE', section: 'companies' }), home)
  const company = reduceCcRoute(home, { type: 'OPEN_RECORD', recordType: 'company', recordId: 'co-1' })
  assert.equal(reduceCcRoute(company, { type: 'OPEN_RECORD', recordType: 'company', recordId: 'co-1' }), company)
  const returned = reduceCcRoute(company, { type: 'NAVIGATE', section: 'companies' })
  assert.deepEqual(returned, home)
})

test('a record without a structured customer identity never inherits the previous customer', () => {
  const company = reduceCcRoute(createInitialRouteState('companies'), { type: 'OPEN_RECORD', recordType: 'company', recordId: 'co-1' })
  const ticket = reduceCcRoute(company, { type: 'OPEN_RECORD', area: 'client-desk', view: 'support', recordType: 'ticket', recordId: 't-2', companyId: null })
  assert.equal(ticket.route.companyId, null)
  const scoped = reduceCcRoute(company, { type: 'OPEN_RECORD', area: 'client-desk', view: 'support', recordType: 'ticket', recordId: 't-3', companyId: 'co-2' })
  assert.equal(scoped.route.companyId, 'co-2')
  assert.deepEqual(reduceCcRoute(ticket, { type: 'BACK' }).route, company.route)
})
