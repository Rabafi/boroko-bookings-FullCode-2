import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { QUERIES, getQuery, validateQueryEnvelope } from '@tsa-bonno/bar-contracts'
import { ALLOWED_QUERIES as modernQueries } from '../../src/main/bar-local/client.js'
import { ALLOWED_QUERIES as legacyQueries } from '../../legacy-pos/src/main/bar-local/client.js'

// A2 (0261): registry + handshake surface for accounting.manual_journal_drafts.
const envelope = (filters) => ({
  contract_version: 1,
  authority_id: randomUUID(),
  authority_epoch: 1,
  query: 'accounting.manual_journal_drafts',
  query_version: 1,
  filters
})

test('accounting.manual_journal_drafts is registered at accounting.read and counted in the handshake', () => {
  const definition = getQuery('accounting.manual_journal_drafts')
  assert.equal(definition.version, 1)
  assert.equal(definition.capability, 'accounting.read')
  assert.equal(Object.keys(QUERIES).length, 109, 'trading calendar extends the query registry')
  for (const query of ['settings.trading_calendar', 'stock.trading_calendar_day']) {
    assert.ok(modernQueries.has(query), `modern client must offer ${query}`)
    assert.ok(legacyQueries.has(query), `legacy client must offer ${query}`)
  }
  assert.ok(modernQueries.has('accounting.manual_journal_drafts'), 'modern client allowlist must offer the query')
  assert.ok(legacyQueries.has('accounting.manual_journal_drafts'), 'legacy client allowlist must offer the query')
})

test('drafts list validator accepts the empty and full filter sets and normalizes them', () => {
  assert.deepEqual(validateQueryEnvelope(envelope({})).filters, {
    outlet_id: null, status: null, search: null, from: null, to: null,
    entry_date_from: null, entry_date_to: null
  })
  const outletId = randomUUID()
  assert.deepEqual(validateQueryEnvelope(envelope({
    outlet_id: outletId, status: 'submitted', search: '  REC-100  ',
    from: '2026-12-01', to: '2026-12-31', limit: 25, cursor: '2026-12-01T10:00:00Z|abc'
  })).filters, {
    outlet_id: outletId, status: 'submitted', search: 'REC-100',
    from: '2026-12-01', to: '2026-12-31',
    entry_date_from: null, entry_date_to: null, limit: 25, cursor: '2026-12-01T10:00:00Z|abc'
  })
  for (const status of ['submitted', 'approved', 'posted']) {
    assert.equal(validateQueryEnvelope(envelope({ status })).filters.status, status)
  }
})

test('drafts list validator refuses unknown keys, invented statuses, bad dates and bad outlets', () => {
  assert.throws(() => validateQueryEnvelope(envelope({ status: 'pending' })), /must be one of submitted, approved, posted/)
  assert.throws(() => validateQueryEnvelope(envelope({ draft_id: randomUUID() })), /not an allowed field/)
  assert.throws(() => validateQueryEnvelope(envelope({ search: 'x'.repeat(201) })), /at most 200/)
  assert.throws(() => validateQueryEnvelope(envelope({ from: '2026-12-31', to: '2026-12-01' })), /on or after/)
  assert.throws(() => validateQueryEnvelope(envelope({ from: 'December' })), /YYYY-MM-DD/)
  assert.throws(() => validateQueryEnvelope(envelope({ outlet_id: 'not-a-uuid' })), /must be a UUID/)
})

test('A2 fencing: draft list cursor is bound to applied filters, snapshot and generation (GL local branch)', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const gl = readFileSync(join(here, '../../src/renderer/src/components/restaurant-accounting/RestaurantGeneralLedger.jsx'), 'utf8')
  // Editable inputs and applied filters are separate state; requests read applied only.
  assert.match(gl, /draftAppliedRef/)
  assert.match(gl, /loadDrafts=async\(cursor=null,applyEdits=false\)/)
  assert.match(gl, /status:applied\.status\|\|undefined,search:applied\.search\|\|undefined/)
  // Editing without applying cannot rebind the old cursor: a cursor is only
  // accepted when it is exactly the next_cursor of the current applied snapshot.
  assert.match(gl, /cursor!==draftListRef\.current\.next_cursor/)
  assert.match(gl, /snapshot_watermark===null/)
  // Applying a new search resets the cursor/snapshot before paging again.
  assert.match(gl, /loadDrafts\(null,true\)/)
  // Stale replies are ignored by generation, for list and review alike.
  assert.match(gl, /generation!==draftListGenerationRef\.current/)
  assert.match(gl, /generation!==draftReviewGenerationRef\.current/)
  // Approve/post re-read the actual draft and check its fresh status first.
  assert.match(gl, /fresh\.status!=='submitted'/)
  assert.match(gl, /fresh\.status!=='approved'/)
  assert.match(gl, /await localApis\.manual\.reviewDraft\(id\)/)
  // Refresh after submit, status resolution, approve and post.
  assert.ok((gl.match(/void loadDrafts\(\)/g) || []).length >= 4, 'draft list must refresh after submit/status/approve/post')
})
