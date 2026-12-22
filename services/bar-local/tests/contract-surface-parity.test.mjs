import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  BAR_LOCAL_ERROR_CODES,
  BarLocalError,
  COMMANDS,
  QUERIES,
  getQuery,
  validateQueryEnvelope
} from '@tsa-bonno/bar-contracts'
import { COMMAND_FUNCTIONS } from '../dist/commands.js'
import { createApiHarness } from './api-harness.mjs'
import { TEST_SETUP_SECRET } from './harness.mjs'
import { ALLOWED_QUERIES as modernQueries, ALLOWED_COMMANDS as modernCommands } from '../../../src/main/bar-local/client.js'
import { ALLOWED_QUERIES as legacyQueries, ALLOWED_COMMANDS as legacyCommands } from '../../../legacy-pos/src/main/bar-local/client.js'

const OWNER_PIN = '1234'

test('production client allowlists cover exactly the versioned service registry', () => {
  for (const queries of [modernQueries, legacyQueries]) assert.deepEqual([...queries].sort(), Object.keys(QUERIES).sort())
  for (const commands of [modernCommands, legacyCommands]) assert.deepEqual([...commands].sort(), Object.keys(COMMANDS).sort())
})
const PARITY_PROBE_KEY = '__parity_probe'
const INTERNAL_HELPERS = [
  'cmd_stock_movement',
  'reverse_sale',
  'reverse_sale_after_close',
  'enforce_sale_discount_capability',
  'assert_discount_policy',
  'query_dispatch_legacy'
]

function runtimeCommandAllowlist() {
  const path = fileURLToPath(new URL('../db/migrations/0031_runtime_execution_allowlist.sql', import.meta.url))
  const sql = readFileSync(path, 'utf8')
  const insert = /INSERT INTO bar_local\.runtime_function_allowlist[\s\S]*?VALUES([\s\S]*?);/.exec(sql)
  assert.ok(insert, '0031 must contain the runtime function allowlist insert')
  const allowlist = new Set([...insert[1].matchAll(/'([^']+)'/g)].map((match) => match[1]))
  // Scan EVERY migration in order (not a hardcoded prefix list): later
  // migrations keep adding cmd_* functions to the runtime allowlist.
  const migrationsDir = fileURLToPath(new URL('../db/migrations/', import.meta.url))
  const migrationFiles = readdirSync(migrationsDir).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort()
  assert.ok(migrationFiles.length > 100, 'migration scan must cover the full ordered chain')
  for (const migration of migrationFiles) {
    const source = readFileSync(fileURLToPath(new URL(`../db/migrations/${migration}`, import.meta.url)), 'utf8')
    for (const values of source.matchAll(/INSERT INTO bar_local\.runtime_function_allowlist[\s\S]*?VALUES([\s\S]*?)(?:ON CONFLICT|;)/g)) {
      for (const match of values[1].matchAll(/'([^']+)'/g)) allowlist.add(match[1])
    }
    for (const dynamic of source.matchAll(/FOREACH v_name IN ARRAY ARRAY\[([\s\S]*?)\]/g)) {
      for (const match of dynamic[1].matchAll(/'([^']+)'/g)) allowlist.add(match[1])
    }
    const removed = /DELETE FROM bar_local\.runtime_function_allowlist WHERE function_name\s*=\s*'([^']+)'/g
    for (const match of source.matchAll(removed)) allowlist.delete(match[1])
  }
  return allowlist
}

test('every registered command has exactly one registered local handler', () => {
  const commandNames = Object.keys(COMMANDS).sort()
  const handlerNames = Object.keys(COMMAND_FUNCTIONS).sort()

  assert.deepEqual(handlerNames, commandNames)
  for (const [command, functionName] of Object.entries(COMMAND_FUNCTIONS)) {
    assert.equal(typeof functionName, 'string', `${command} handler must be a function name`)
    assert.match(functionName, /^bar_local\.cmd_[a-z0-9_]+$/, `${command} must map to a local cmd_ function`)
    assert.equal(COMMAND_FUNCTIONS[command], functionName, `${command} must have one stable handler`)
  }
  // A small set of handlers intentionally dispatch on the envelope command
  // (manual journal maker/checker, period-close parity, payroll parity);
  // every other command must own a unique handler function.
  const sharedDispatchHandlers = new Set([
    'bar_local.cmd_manual_journal_action',
    'bar_local.cmd_period_close_parity',
    'bar_local.cmd_accounting_payroll_parity',
    'bar_local.cmd_accounting_payroll_roster',
  ])
  const commandsByHandler = new Map()
  for (const [command, functionName] of Object.entries(COMMAND_FUNCTIONS)) {
    commandsByHandler.set(functionName, [...(commandsByHandler.get(functionName) ?? []), command])
  }
  for (const [functionName, commands] of commandsByHandler) {
    assert.ok(
      commands.length === 1 || sharedDispatchHandlers.has(functionName),
      `${functionName} is shared by ${commands.join(', ')} but is not a known command dispatcher`
    )
  }
})

test('command handler mappings and the current local migration allowlist agree exactly', () => {
  const allowlist = runtimeCommandAllowlist()
  const handlerFunctions = new Set(
    Object.values(COMMAND_FUNCTIONS).map((functionName) => functionName.replace(/^bar_local\./, ''))
  )
  const allowlistedCommands = new Set([...allowlist].filter((name) => name.startsWith('cmd_')))

  assert.deepEqual([...handlerFunctions].sort(), [...allowlistedCommands].sort())

  for (const [command, functionName] of Object.entries(COMMAND_FUNCTIONS)) {
    const unqualified = functionName.replace(/^bar_local\./, '')
    assert.equal(allowlist.has(unqualified), true, `${command} maps to non-allowlisted function ${unqualified}`)
  }
  for (const functionName of allowlistedCommands) {
    assert.equal(
      handlerFunctions.has(functionName),
      true,
      `allowlisted function ${functionName} has no command handler mapping`
    )
  }
})

test('internal SQL helpers are absent from the runtime command allowlist', () => {
  const allowlist = runtimeCommandAllowlist()
  for (const helper of INTERNAL_HELPERS) {
    assert.equal(allowlist.has(helper), false, `${helper} must not be callable as a runtime command`)
  }
})

test('every registered query has a version and validator accepted by the query envelope', () => {
  const scope = { authority_id: randomUUID(), authority_epoch: 1 }
  const queryNames = Object.keys(QUERIES)

  assert.ok(queryNames.length > 0)
  for (const [name, definition] of Object.entries(QUERIES)) {
    assert.equal(typeof definition.version, 'number', `${name} query version must be present`)
    assert.ok(Number.isInteger(definition.version) && definition.version > 0, `${name} query version must be positive`)
    assert.equal(typeof definition.validate, 'function', `${name} query validator must be present`)
    assert.ok(definition.validate.length > 0, `${name} query validator must accept filters`)
    assert.equal(typeof definition.capability, 'string')
    assert.ok(definition.capability.length > 0)

    // Queries with required identity/date filters get valid fixtures; every
    // other query must accept the empty filter set.
    const requiredFilterFixtures = {
      'outbox.bundle.get': () => ({ batch_id: randomUUID() }),
      'loyalty.account.get': () => ({ customer_id: randomUUID() }),
      'accounting.records': () => ({ kind: 'bank_accounts' }),
      'accounting.payroll.detail': () => ({ record_id: randomUUID() }),
      'accounting.payroll.roster': () => ({ period_start: '2026-11-01', period_end: '2026-11-30' }),
      'accounting.payroll.roster.snapshot': () => ({ record_id: randomUUID() }),
      'accounting.manual_journal': () => ({ draft_id: randomUUID() }),
      'catalogue.price_preview': () => ({ ids: [randomUUID()], method: 'percent', amount: '10',
        effective_date: null, tax_basis: 'exclusive', rounding: 'half_up' }),
      'accounting.period_close.checklist': () => ({ period: '2026-11' }),
      'sales.quote': () => ({ shift_id: randomUUID(), items: [{ combo_id: randomUUID(), combo_version: 1, quantity: '1', selections: [{ slot_id: randomUUID(), menu_item_id: randomUUID(), modifiers: [] }] }] }),
      'tabs.settlement_quote': () => ({ tab_id: randomUUID(), expected_version: 1 }),
      'control.checklist.get': () => ({ checklist_id: randomUUID() }),
      'cashup.proof_attachments': () => ({ cashup_id: randomUUID() }),
      'cashup.proof_content': () => ({ cashup_id: randomUUID(), attachment_id: randomUUID() }),
    }
    const validated = validateQueryEnvelope({
      contract_version: 1,
      ...scope,
      query: name,
      query_version: definition.version,
      filters: requiredFilterFixtures[name] ? requiredFilterFixtures[name]() : {}
    })
    assert.equal(validated.query, name)
    assert.equal(validated.query_version, definition.version)
    assert.equal(typeof validated.filters, 'object')
  }

  const unknownQuery = 'queries.not_a_registered_query'
  assert.throws(
    () => getQuery(unknownQuery),
    (error) => error instanceof BarLocalError && error.code === BAR_LOCAL_ERROR_CODES.QUERY_NOT_REGISTERED
  )
  assert.throws(
    () => validateQueryEnvelope({
      contract_version: 1,
      ...scope,
      query: unknownQuery,
      query_version: 1,
      filters: {}
    }),
    (error) => error instanceof BarLocalError && error.code === BAR_LOCAL_ERROR_CODES.QUERY_NOT_REGISTERED
  )
  assert.throws(
    () => validateQueryEnvelope({
      contract_version: 1,
      ...scope,
      query: 'outbox.bundle.get',
      query_version: 1,
      filters: { batch_id: 'not-a-uuid' }
    }),
    (error) => error instanceof BarLocalError && error.code === BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED
  )
  assert.deepEqual(validateQueryEnvelope({
    contract_version: 1, ...scope, query: 'accounting.journal_entries', query_version: 1,
    filters: { from: '2026-11-01', to: '2026-11-30', account_code: '1000', limit: 50 }
  }).filters, { from: '2026-11-01', to: '2026-11-30', account_code: '1000', limit: 50 })
  assert.throws(() => validateQueryEnvelope({
    contract_version: 1, ...scope, query: 'accounting.journal_entries', query_version: 1,
    filters: { from: 'November', limit: 50 }
  }), (error) => error instanceof BarLocalError && error.code === BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED)
})

test('HTTP command routing reaches validators for every registered command', async (t) => {
  const h = await createApiHarness(t)
  const ownerSetupBody = {
      provisioning_id: randomUUID(),
      device_token: `bld_${randomUUID().replaceAll('-', '')}${randomUUID().replaceAll('-', '')}`,
      setup_secret: TEST_SETUP_SECRET,
      business_name: 'Contract Parity Bar',
      outlet_name: 'Main Bar',
      owner_name: 'Parity Owner',
      pin: OWNER_PIN,
      currency: 'BWP',
      timezone: 'Africa/Gaborone',
      device_name: 'Parity Till',
      device_platform: 'modern',
      business_profile: {
        company_name: 'Parity Bar Limited', address: '1 Main Road', city: 'Gaborone', country: 'Botswana',
        phone: '+267 70000000', email: 'owner@parity.example', website: 'https://parity.example', vat_number: 'BW123'
      }
    }
  const setupResponse = await h.request('/v1/setup/owner', { body: ownerSetupBody })
  assert.equal(setupResponse.status, 201, JSON.stringify(setupResponse.body))
  const savedProfile = await h.migrator.query('SELECT profile FROM bar_local.business WHERE id = $1', [setupResponse.body.business_id])
  assert.deepEqual(savedProfile.rows[0].profile, {
    company_name: 'Parity Bar Limited', address: '1 Main Road', city: 'Gaborone', country: 'Botswana',
    phone: '+267 70000000', email: 'owner@parity.example', website: 'https://parity.example', vat_number: 'BW123'
  })
  const setupRetry = await h.request('/v1/setup/owner', { body: ownerSetupBody })
  assert.equal(setupRetry.status, 201, JSON.stringify(setupRetry.body))
  assert.equal(setupRetry.body.business_id, setupResponse.body.business_id, 'same operation retry returns the original Bar identity')
  const profileAudit = await h.migrator.query(
    "SELECT count(*)::integer AS count FROM bar_local.audit_log WHERE business_id = $1 AND action = 'business.profile_saved'",
    [setupResponse.body.business_id]
  )
  assert.equal(profileAudit.rows[0].count, 1, 'same operation retry does not duplicate profile audit')
  const setup = { ...setupResponse.body, device_token: setupResponse.stagedDeviceToken }

  const login = await h.request('/v1/sessions', {
    deviceToken: setup.device_token,
    body: { email: 'owner@example.test', password: 'test owner password 123' }
  })
  assert.equal(login.status, 201, JSON.stringify(login.body))
  const auth = { token: login.body.session_token, deviceId: setup.device_id }

  const scope = {
    authority_id: setup.authority_id,
    authority_epoch: setup.authority_epoch,
    business_id: setup.business_id,
    outlet_id: setup.outlet_id,
    device_id: setup.device_id
  }
  const envelope = (command) => ({
    contract_version: 1,
    operation_id: randomUUID(),
    command,
    ...scope,
    payload: { [PARITY_PROBE_KEY]: true }
  })

  const unknownQuery = await h.request('/v1/queries/queries.not_a_registered_query', {
    ...auth,
    body: {
      contract_version: 1,
      authority_id: scope.authority_id,
      authority_epoch: scope.authority_epoch,
      filters: {}
    }
  })
  assert.equal(unknownQuery.status, 400, JSON.stringify(unknownQuery.body))
  assert.equal(unknownQuery.body.ok, false)
  assert.equal(unknownQuery.body.code, 'QUERY_NOT_REGISTERED')

  const failures = []
  for (const command of Object.keys(COMMANDS)) {
    const response = await h.request('/v1/commands', { ...auth, body: envelope(command) })
    if (response.status !== 400 || response.body?.ok !== false || response.body?.code !== 'VALIDATION_FAILED') {
      failures.push({
        command,
        status: response.status,
        code: response.body?.code ?? null,
        message: response.body?.message ?? null
      })
    }
  }
  assert.deepEqual(
    failures,
    [],
    `commands accepted an unknown payload key or failed before validation: ${JSON.stringify(failures, null, 2)}`
  )
})
