// Mixed Modern/Legacy contract parity (R04/R08 follow-up, bounded to the
// contract level): both pinned bar-local clients must accept the identical
// command/query surface for the serving-principal and paired-handover
// flows, so a Modern till and a Legacy POS cannot drift into accepting
// different money-moving commands against the same Bar service.
// Rendered mixed-pair behaviour (two tills trading live) remains an
// external gate and is NOT claimed here. Note the known surface asymmetry
// this test deliberately does not paper over: Modern has an
// activateOperator/servingPrincipal overlay, Legacy's single login session
// is its till identity; allowlist parity is what is pinned below.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALLOWED_COMMANDS as MODERN_COMMANDS, ALLOWED_QUERIES as MODERN_QUERIES } from '../../src/main/bar-local/client.js'
import { ALLOWED_COMMANDS as LEGACY_COMMANDS, ALLOWED_QUERIES as LEGACY_QUERIES } from '../../legacy-pos/src/main/bar-local/client.js'

// Commands exercised by the R04 serving-attribution and R08 paired
// close/repair flows (plus the drawer-close blockers that guard them).
const FLOW_COMMANDS = [
  'sale.commit',
  'tab.open',
  'tab.add',
  'tab.settle',
  'shift.open',
  'drawer.movement',
  'drawer.period.open',
  'drawer.period.handover',
  'drawer.period.submit',
  'drawer.period.review',
  'cashup.handover',
  'cashup.review',
  'workforce.clock.in',
  'workforce.attendance.repair_clock_out'
]

const FLOW_QUERIES = [
  'menu.availability',
  'sales.quote',
  'tabs.settlement_quote',
  'sales.mine',
  'cashup.mine',
  'cashup.returned_mine',
  'cashup.pending',
  'cashup.summary',
  'drawer.open_shifts',
  'workforce.attendance.stranded',
  'shift.current'
]

test('Modern and Legacy clients pin identical command allowlists', () => {
  assert.deepEqual([...MODERN_COMMANDS].sort(), [...LEGACY_COMMANDS].sort())
  assert.equal(MODERN_COMMANDS.size, LEGACY_COMMANDS.size)
  assert.ok(MODERN_COMMANDS.size > 100, 'pin is the full registry surface, not a stub')
})

test('Modern and Legacy clients pin identical query allowlists', () => {
  assert.deepEqual([...MODERN_QUERIES].sort(), [...LEGACY_QUERIES].sort())
  assert.equal(MODERN_QUERIES.size, LEGACY_QUERIES.size)
  assert.ok(MODERN_QUERIES.size > 50)
})

test('both clients accept every R04/R08 flow command and query', () => {
  for (const command of FLOW_COMMANDS) {
    assert.ok(MODERN_COMMANDS.has(command), `modern client accepts ${command}`)
    assert.ok(LEGACY_COMMANDS.has(command), `legacy client accepts ${command}`)
  }
  for (const query of FLOW_QUERIES) {
    assert.ok(MODERN_QUERIES.has(query), `modern client accepts ${query}`)
    assert.ok(LEGACY_QUERIES.has(query), `legacy client accepts ${query}`)
  }
})
