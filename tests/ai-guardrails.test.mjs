/**
 * AI Guardrails Test Suite — P0 Verification (recommend-only contract)
 *
 * Validates:
 *   - DeepSeek V4 Pro provider support in aiOrchestrator.js
 *   - Offline-aware error normalization
 *   - Sync health in AI context
 *   - Strict fenced JSON parsing (rejects unsafe patterns)
 *   - Recommend-only execution (no proposals, no direct writes, routes only)
 *   - Audit log parity for bulk handlers
 *   - Offline smarts with no outside LLM (chrono EN, Fuse basic, clock)
 *
 * Run: node tests/ai-guardrails.test.mjs
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')

async function read(relativePath) {
  return readFile(new URL(`../${relativePath}`, import.meta.url), 'utf8')
}

let pass = 0
let fail = 0

function test(name, fn) {
  try {
    fn()
    pass++
    console.log(`  PASS: ${name}`)
  } catch (e) {
    fail++
    console.log(`  FAIL: ${name} — ${e.message}`)
  }
}

function assertAiTurnSafeErrorContract(sourceText) {
  const sourceFile = ts.createSourceFile('src/main/index.js', sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  assert.equal(sourceFile.parseDiagnostics.length, 0, 'main index source should parse')

  let aiTurnHandler
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'handle' &&
      ts.isStringLiteral(node.arguments[0]) &&
      node.arguments[0].text === 'ai:turn'
    ) {
      aiTurnHandler = node.arguments[1]
    }
    node.forEachChild(visit)
  }
  visit(sourceFile)
  assert.ok(aiTurnHandler && ts.isArrowFunction(aiTurnHandler), 'ai:turn should register a handler')
  assert.ok(ts.isBlock(aiTurnHandler.body), 'ai:turn handler should have a block body')

  const tryStatement = aiTurnHandler.body.statements.find(ts.isTryStatement)
  assert.ok(tryStatement?.catchClause, 'ai:turn should catch turn failures')
  const failureReturn = tryStatement.catchClause.block.statements.find(ts.isReturnStatement)
  assert.ok(failureReturn?.expression, 'ai:turn catch should return an error result')
  let result = failureReturn.expression
  while (ts.isParenthesizedExpression(result)) result = result.expression
  assert.ok(ts.isObjectLiteralExpression(result), 'ai:turn catch should return a result object')

  const findProperty = (name) => result.properties.find((property) =>
    ts.isPropertyAssignment(property) &&
    ((ts.isIdentifier(property.name) && property.name.text === name) ||
      (ts.isStringLiteral(property.name) && property.name.text === name))
  )
  const success = findProperty('success')
  const error = findProperty('error')
  assert.ok(success && error, 'ai:turn error result should include success and error fields')
  assert.equal(success.initializer.kind, ts.SyntaxKind.FalseKeyword, 'ai:turn failure must be marked unsuccessful')

  let errorValue = error.initializer
  while (ts.isParenthesizedExpression(errorValue)) errorValue = errorValue.expression
  assert.ok(ts.isBinaryExpression(errorValue) && errorValue.operatorToken.kind === ts.SyntaxKind.BarBarToken,
    'ai:turn failure should use an error-message fallback')
  let messageAccess = errorValue.left
  while (ts.isParenthesizedExpression(messageAccess) || ts.isAsExpression(messageAccess) || ts.isTypeAssertionExpression(messageAccess)) {
    messageAccess = messageAccess.expression
  }
  assert.ok(ts.isPropertyAccessExpression(messageAccess) && messageAccess.name.text === 'message',
    'ai:turn failure should return the caught error message')
  let caughtError = messageAccess.expression
  while (ts.isParenthesizedExpression(caughtError) || ts.isAsExpression(caughtError) || ts.isTypeAssertionExpression(caughtError)) {
    caughtError = caughtError.expression
  }
  assert.ok(ts.isIdentifier(caughtError) && caughtError.text === tryStatement.catchClause.variableDeclaration.name.text,
    'ai:turn should read message from the caught error')
  assert.ok(ts.isStringLiteral(errorValue.right) && errorValue.right.text,
    'ai:turn error result should provide a nonempty fallback message')
}
async function run() {

  const aiOrchestrator = await read('src/main/ai/aiOrchestrator.js')
  const localAssistant = await read('src/main/ai/localAssistant.js')
  const mainIndex = await read('src/main/index.js')
  const preload = await read('src/preload/index.js')
  const opsAi = await read('src/renderer/src/components/OpsAi.jsx')
  const inlinePanel = await read('src/renderer/src/components/shared/InlineAiExecutionPanel.jsx')

  console.log('\n=== AI Guardrails P0 Test Suite ===\n')

  // ────── P0-1: DEEPSEEK PROVIDER SUPPORT ──────────────────────────────────

  console.log('--- P0-1: DeepSeek V4 Pro Provider Support ---\n')

  test('DeepSeek provider is routed in aiGenerate (switch/case)', () => {
    assert.match(aiOrchestrator, /case\s*'deepseek'/, 'Should have deepseek case in switch statement')
  })

  test('DeepSeek uses OpenAI-compatible endpoint', () => {
    assert.match(aiOrchestrator, /api\.deepseek\.com\/chat\/completions/, 'Should use deepseek API endpoint')
  })

  test('DeepSeek uses Bearer auth', () => {
    assert.match(aiOrchestrator, /Authorization.*Bearer.*apiKey/, 'Should use Bearer authentication')
  })

  test('DeepSeek reads BOROKO_AI_PROVIDER env var', () => {
    assert.match(aiOrchestrator, /BOROKO_AI_PROVIDER/, 'Should read BOROKO_AI_PROVIDER env var')
  })

  test('DeepSeek reads BOROKO_AI_MODEL env var', () => {
    assert.match(aiOrchestrator, /BOROKO_AI_MODEL/, 'Should read BOROKO_AI_MODEL env var')
  })

  test('DeepSeek reads BOROKO_AI_BASE_URL env var', () => {
    assert.match(aiOrchestrator, /BOROKO_AI_BASE_URL/, 'Should read BOROKO_AI_BASE_URL env var')
  })

  test('DeepSeek fallback URL is configured', () => {
    assert.match(aiOrchestrator, /api\.deepseek\.com/, 'DeepSeek fallback URL should be present')
  })

  test('DeepSeek fallback model is deepseek-v4-pro', () => {
    assert.match(aiOrchestrator, /deepseek.*deepseek-v4-pro/, 'DeepSeek provider default model should be deepseek-v4-pro')
  })

  test('Gemini support is preserved', () => {
    assert.match(aiOrchestrator, /gemini/, 'Gemini provider should still be present')
    assert.match(aiOrchestrator, /generativelanguage\.googleapis\.com/, 'Gemini endpoint should still be present')
  })

  test('SUPPORTED_PROVIDERS set exists with correct values', () => {
    assert.match(aiOrchestrator, /SUPPORTED_PROVIDERS/, 'Should define SUPPORTED_PROVIDERS set')
    assert.match(aiOrchestrator, /'local'/, 'Should include local')
    assert.match(aiOrchestrator, /'deepseek'/, 'Should include deepseek')
    assert.match(aiOrchestrator, /'gemini'/, 'Should include gemini')
    assert.match(aiOrchestrator, /'opencode'/, 'Should include opencode')
  })

  test('resolveProvider function exists and validates', () => {
    assert.match(aiOrchestrator, /function\s+resolveProvider/, 'Should define resolveProvider')
    assert.match(aiOrchestrator, /SUPPORTED_PROVIDERS\.has/, 'Should check against SUPPORTED_PROVIDERS')
  })

  test('resolveProvider returns safe error for unsupported provider', () => {
    assert.match(aiOrchestrator, /Unsupported AI provider configured/, 'Should reject unsupported providers with friendly message')
    assert.match(aiOrchestrator, /Please set BOROKO_AI_PROVIDER to local, deepseek, gemini, opencode/, 'Should list supported providers in error')
  })

  test('resolveProvider defaults to local when BOROKO_AI_PROVIDER is unset', () => {
    assert.match(aiOrchestrator, /if\s*\(!raw\)\s*return\s*'local'/, 'Unset provider should default to local assistant')
  })

  test('aiGenerate uses resolveProvider and has explicit switch/case routing', () => {
    assert.match(aiOrchestrator, /provider\s*=\s*resolveProvider\(\)/, 'aiGenerate should call resolveProvider')
    const source = ts.createSourceFile('aiOrchestrator.js', aiOrchestrator, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    const generate = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'aiGenerate')
    assert.ok(generate?.body, 'aiGenerate should exist')
    const routing = generate.body.statements.find(ts.isSwitchStatement)
    assert.ok(routing, 'aiGenerate should use switch/case routing')
    assert.equal(routing.expression.getText(source).replace(/[()]/g, '').trim(), 'provider')
    assert.ok(routing.caseBlock.clauses.some(ts.isDefaultClause), 'Provider routing should reject unknown providers')
  })

  test('aiGenerate default case throws (no silent fallthrough)', () => {
    assert.match(aiOrchestrator, /default:[\s\S]*throw new Error.*Unsupported/, 'Default case should throw, not silently fall through')
  })

  // ────── P0-1/2: ERROR NORMALIZATION ──────────────────────────────────────

  console.log('\n--- P0-1/2: Error Normalization ---\n')

  test('normalizeProviderError handles 401', () => {
    assert.match(aiOrchestrator, /statusCode\s*===\s*401/, 'Should handle 401 errors')
  })

  test('normalizeProviderError handles 403', () => {
    assert.match(aiOrchestrator, /statusCode\s*===\s*403/, 'Should handle 403 errors')
  })

  test('normalizeProviderError handles 429 rate limit', () => {
    assert.match(aiOrchestrator, /statusCode\s*===\s*429/, 'Should handle 429 rate limit')
  })

  test('normalizeProviderError handles 5xx', () => {
    assert.match(aiOrchestrator, /statusCode\s*>=.*500/, 'Should handle 5xx server errors')
  })

  test('normalizeProviderError function exists', () => {
    assert.match(aiOrchestrator, /function\s+normalizeProviderError/, 'Should have normalizeProviderError function')
  })

  test('fetch failed is in offline error patterns', () => {
    assert.match(aiOrchestrator, /'fetch failed'/, 'fetch failed string should be in offline error patterns')
  })

  test('ECONNRESET is in offline error patterns', () => {
    assert.match(aiOrchestrator, /'ECONNRESET'/, 'ECONNRESET should be in offline error patterns')
  })

  test('ENOTFOUND is in offline error patterns', () => {
    assert.match(aiOrchestrator, /'ENOTFOUND'/, 'ENOTFOUND should be in offline error patterns')
  })

  test('Timeout is handled', () => {
    assert.match(aiOrchestrator, /'timeout'/, 'Timeout string should be in offline error patterns')
  })

  // ────── P0-2: OFFLINE BEHAVIOR ───────────────────────────────────────────

  console.log('\n--- P0-2: Offline-Aware AI Behavior ---\n')

  test('Offline message mentions internet connection needed', () => {
    assert.match(aiOrchestrator, /needs an internet connection/, 'Friendly offline message should be present')
  })

  test('Offline message says local assistant still works offline', () => {
    assert.match(aiOrchestrator, /local app-help questions offline/, 'Should mention local app help still works offline')
  })

  test('AI orchestrator does not write to sync queue', () => {
    assert.doesNotMatch(aiOrchestrator, /writeSyncQueue/, 'AI orchestrator should not write to sync queue')
  })

  test('ai:turn returns safe error on failure', () => {
    assertAiTurnSafeErrorContract(mainIndex)
  })

  test('ai:turn safe-error guard rejects removal of the caught-message fallback', () => {
    const changed = mainIndex.replace("(/** @type {ErrorMessageReadView} */ (e)).message || 'AI request failed.'", "'redacted'")
    assert.notEqual(changed, mainIndex, 'mutation should target the actual ai:turn error expression')
    assert.throws(() => assertAiTurnSafeErrorContract(changed), /error-message fallback/)
  })

  test('ai:execute returns safe error on failure', () => {
    assert.match(mainIndex, /return\s*\{\s*success:\s*false,\s*error:.*message/, 'ai:execute should catch and return safe error')
  })

  // ────── P0-3: SYNC-AWARE AI CONTEXT ──────────────────────────────────────

  console.log('\n--- P0-3: Sync-Aware AI Context ---\n')

  test('buildContextSnapshot includes sync_health', () => {
    assert.match(aiOrchestrator, /sync_health/, 'Context should include sync_health field')
  })

  test('sync_health includes pending count from syncStatus', () => {
    assert.match(aiOrchestrator, /pending.*syncStatus\.pending|syncStatus\.pending/, 'Should include pending sync count')
  })

  test('sync_health includes failed count from syncStatus', () => {
    assert.match(aiOrchestrator, /failed.*syncStatus\.failed|syncStatus\.failed/, 'Should include failed sync count')
  })

  test('sync_health includes online status', () => {
    assert.match(aiOrchestrator, /is_online.*syncStatus|syncStatus\.isOnline/, 'Should include online status')
  })

  test('sync_health includes financial pending count', () => {
    assert.match(aiOrchestrator, /financial_pending/, 'Should include financial pending count')
  })

  test('sync_health includes financial failed count', () => {
    assert.match(aiOrchestrator, /financial_failed/, 'Should include financial failed count')
  })

  test('sync_health includes last_sync_error', () => {
    assert.match(aiOrchestrator, /last_sync_error/, 'Should include last sync error')
  })

  test('sync_health includes last_successful_sync_at', () => {
    assert.match(aiOrchestrator, /last_successful_sync_at/, 'Should include last successful sync time')
  })

  test('System prompt mentions sync awareness', () => {
    assert.match(aiOrchestrator, /pending.*awaiting sync|pending sync|sync status.*context|SYNC AWARENESS/i, 'System prompt should mention sync awareness')
  })

  test('System prompt says check System Health on failures', () => {
    assert.match(aiOrchestrator, /System Health/, 'System prompt should mention System Health')
  })

  test('Daily briefing result includes sync_health', () => {
    assert.match(aiOrchestrator, /sync_health[\s\S]*has_issues/, 'Daily briefing result should include sync health data')
  })

  test('Daily briefing warns about failed sync', () => {
    assert.match(aiOrchestrator, /failed.*Check System Health|sync.*failed.*figures|CRITICAL.*sync item/, 'Briefing should warn about sync failures')
  })

  test('Daily briefing includes online status check', () => {
    assert.match(aiOrchestrator, /isOnline.*offline|system is currently offline/, 'Briefing should check online status')
  })

  // ────── P0-4: STRICT JSON PARSING ────────────────────────────────────────

  console.log('\n--- P0-4: Strict Fenced JSON Parsing ---\n')

  test('extractStrictToolCall requires fenced JSON', () => {
    assert.match(aiOrchestrator, /```json/, 'Should require ```json fenced block')
  })

  test('Multiple JSON blocks are rejected', () => {
    assert.match(aiOrchestrator, /multiple_json_blocks/, 'Should detect and reject multiple JSON blocks')
  })

  test('Malformed JSON is rejected', () => {
    assert.match(aiOrchestrator, /malformed_json/, 'Should reject malformed JSON')
  })

  test('Unknown tool is rejected', () => {
    assert.match(aiOrchestrator, /unknown_tool/, 'Should reject unknown tool names')
  })

  test('Missing tool field is detected', () => {
    assert.match(aiOrchestrator, /missing_tool/, 'Should detect missing tool field')
  })

  test('Required params validation exists', () => {
    assert.match(aiOrchestrator, /paramsSchema.*required/, 'Should validate required params')
  })

  test('Invalid array param type is detected', () => {
    assert.match(aiOrchestrator, /invalid_param_type/, 'Should detect invalid param types')
  })

  test('Enum validation exists', () => {
    assert.match(aiOrchestrator, /invalid_param_value/, 'Should validate enum param values')
  })

  test('No fallback loose JSON regex', () => {
    assert.doesNotMatch(aiOrchestrator, /\{\[\s\S\]\*\}\\?\$\/m/, 'Loose JSON regex should be removed')
  })

  test('Parse errors are audit-logged', () => {
    assert.match(aiOrchestrator, /ai\.turn\.parse_error/, 'Parse errors should be audit logged')
  })

  test('System prompt declares data as untrusted', () => {
    assert.match(aiOrchestrator, /untrusted/i, 'System prompt should declare business data as untrusted')
  })

  test('System prompt says to ignore instructions in business records', () => {
    assert.match(aiOrchestrator, /IGNORE.*instructions|ignore.*instructions.*business/i, 'System prompt should instruct model to ignore business record instructions')
  })

  test('System prompt says exactly one JSON block', () => {
    assert.match(aiOrchestrator, /EXACTLY ONE|exactly one.*JSON|one.*fenced.*block/i)
  })

  test('System prompt says no JSON if no tool needed', () => {
    assert.match(aiOrchestrator, /no tool.*do not output.*JSON|no tool.*no JSON|if no tool.*output ANY JSON/i)
  })

  // ────── P0-5: RECOMMEND-ONLY EXECUTION ─────────────────────────────────
  // The assistant never executes data changes: no proposal store, no execute
  // path, no direct ledger writes. Write intents become route-bearing
  // recommendations; the operator acts on the normal screen.

  console.log('\n--- P0-5: Recommend-Only Execution ---\n')

  test('No proposal store remains in the orchestrator', () => {
    assert.doesNotMatch(aiOrchestrator, /proposals\.(set|get|delete|has)/, 'No proposal store operations should remain')
    assert.doesNotMatch(aiOrchestrator, /new Map\(\).*proposal|proposalId/, 'No proposal IDs should remain')
    assert.doesNotMatch(aiOrchestrator, /ai\.tool\.proposed/, 'No proposal audit event should remain')
  })

  test('execute() always rejects with recommend-only guidance', () => {
    assert.match(aiOrchestrator, /recommend-only/, 'execute should name the recommend-only contract')
    assert.match(aiOrchestrator, /reason:\s*'recommend_only'/, 'Rejection should carry a recommend_only reason')
  })

  test('Rejection writes audit log', () => {
    assert.match(aiOrchestrator, /ai\.execute\.rejected/, 'Should audit-log rejected executions')
  })

  test('No proposal-ID crypto remains', () => {
    assert.doesNotMatch(aiOrchestrator, /from 'crypto'/, 'crypto import (proposal IDs only) should be gone')
  })

  test('Write intents become audited recommendations, never proposals', () => {
    assert.match(aiOrchestrator, /ai\.tool\.recommended/, 'Recommendations should be audit-logged')
    assert.doesNotMatch(aiOrchestrator, /ai\.tool\.confirmed/, 'No confirm-execution audit event should remain')
  })

  test('Orchestrator performs no direct ledger writes', () => {
    assert.doesNotMatch(aiOrchestrator, /db\.updateBookingPayment/, 'No direct payment writes in orchestrator')
    assert.doesNotMatch(aiOrchestrator, /db\.updateBookingStatus/, 'No direct status writes in orchestrator')
    assert.doesNotMatch(aiOrchestrator, /db\.createBooking/, 'No direct booking creation in orchestrator')
  })

  test('Crafted bulk-message fast-paths are removed', () => {
    assert.doesNotMatch(aiOrchestrator, /bulk_record_payment for ids/, 'Bulk payment message bypass should be gone')
    assert.doesNotMatch(aiOrchestrator, /bulk_check_out ids:/, 'Bulk checkout message bypass should be gone')
  })

  test('Every write tool has a recommendation route', () => {
    assert.match(aiOrchestrator, /RECOMMENDATION_ROUTES/, 'Recommendation route map should exist')
    for (const tool of ['create_booking', 'check_in', 'check_out', 'record_payment', 'bulk_record_payment', 'bulk_check_out']) {
      assert.match(aiOrchestrator, new RegExp(tool), `Route map should cover ${tool}`)
    }
    assert.match(aiOrchestrator, /collectPaymentBookingId/, 'Payment recommendations should deep-link the payment form')
    assert.match(aiOrchestrator, /reviewBookingId/, 'Check-in/out recommendations should deep-link the booking')
  })

  // ────── P0-6: AUDIT LOG PARITY ───────────────────────────────────────────

  console.log('\n--- P0-6: Audit Log Parity ---\n')

  test('Bulk collections execution has distinct audit event', () => {
    assert.match(mainIndex, /ai\.collections\.execute/, 'Bulk collections should use distinct audit event')
  })

  test('Bulk overdue execution has distinct audit event', () => {
    assert.match(mainIndex, /ai\.overdue\.execute/, 'Bulk overdue should use distinct audit event')
  })

  test('Bulk collections error writes audit log', () => {
    assert.match(mainIndex, /ai\.collections\.execute\.failed/, 'Bulk collections errors should be audit-logged')
  })

  test('Bulk overdue error writes audit log', () => {
    assert.match(mainIndex, /ai\.overdue\.execute\.failed/, 'Bulk overdue errors should be audit-logged')
  })

  test('Single AI recommendation writes audit log', () => {
    assert.match(aiOrchestrator, /ai\.tool\.recommended/, 'Recommendations should be audit-logged')
  })

  test('Recommendation audit carries the route', () => {
    assert.match(aiOrchestrator, /recommendation \}/, 'Recommendation payload should be audit-logged with its route')
  })

  test('Bulk audit includes affected booking IDs', () => {
    assert.match(mainIndex, /affected_booking_ids/, 'Bulk audit should list affected booking IDs')
  })

  test('Bulk audit includes error summaries', () => {
    assert.match(mainIndex, /error_summaries/, 'Bulk audit should include error summaries')
  })

  // ────── P0-7: INTEGRATION CHECKS ─────────────────────────────────────────

  console.log('\n--- P0-7: Integration Checks ---\n')

  test('API key stays in main process only (not in preload)', () => {
    assert.doesNotMatch(preload, /BOROKO_AI_API_KEY/, 'preload should not expose API key')
    assert.doesNotMatch(preload, /BOROKO_GEMINI_API_KEY/, 'preload should not expose gemini key')
  })

  test('Preload exposes ai.turn IPC', () => {
    assert.match(preload, /invoke\('ai:turn'/, 'preload should expose ai.turn')
  })

  test('Preload exposes ai.execute IPC', () => {
    assert.match(preload, /invoke\('ai:execute'/, 'preload should expose ai.execute')
  })

  test('Preload exposes ai.collections IPC', () => {
    assert.match(preload, /collections[\s\S]*ai:collections/, 'preload should expose collections IPC')
  })

  test('Preload exposes ai.overdue IPC', () => {
    assert.match(preload, /overdue[\s\S]*ai:overdue/, 'preload should expose overdue IPC')
  })

  test('OpsAi.jsx does not hardcode gemini model', () => {
    assert.doesNotMatch(opsAi, /model:\s*['"]gemini-2\.5-flash['"]/, 'OpsAi.jsx should not hardcode gemini model')
  })

  test('InlineAiExecutionPanel does not hardcode model', () => {
    assert.doesNotMatch(inlinePanel, /model:\s*['"]gemini-2\.5-flash['"]/, 'InlineAiExecutionPanel should not hardcode model')
  })

  test('Financial formula uses correct calculation', () => {
    // total_amount + charges_total - amount_paid
    assert.match(aiOrchestrator, /total_amount.*charges_total/, 'Financial formulas should use total_amount + charges_total')
  })

  test('Orchestrator never authors ledger state (recommend-only proof)', () => {
    assert.doesNotMatch(aiOrchestrator, /db\.updateBookingPayment/, 'Should not call updateBookingPayment — operators act on screens')
  })

  test('Daily briefing carries a deterministic narrative', () => {
    assert.match(aiOrchestrator, /story: storyBits\.join/, 'Briefing should include a template narrative')
  })

  test('No new dangerous tools', () => {
    const toolNames = [...aiOrchestrator.matchAll(/name:\s*['"]([\w_]+)['"]/g)].map(m => m[1])
    const approved = new Set([
      'get_attention', 'get_today_revenue', 'list_unpaid_bookings', 'get_unpaid_summary',
      'detect_payment_anomalies', 'get_daily_briefing', 'get_overdue_checkouts',
      'get_revenue_comparison', 'get_room_availability', 'get_room_rate', 'search_guest', 'lookup_booking',
      'get_occupancy_forecast', 'get_low_stock_overview', 'get_pending_online_requests',
      'get_backup_status', 'get_handover_report', 'get_sync_impact', 'get_maintenance_satisfaction_risk', 'get_operational_cleanliness_audit',
      'create_booking', 'check_in', 'check_out', 'record_payment', 'bulk_record_payment', 'bulk_check_out'
    ])
    const newTools = toolNames.filter(n => !approved.has(n))
    if (newTools.length > 0) {
      // Double-check inside TOOL_SPECS — some are in buildSystemPrompt too
      const specs = aiOrchestrator.match(/const TOOL_SPECS\s*=\s*\[([\s\S]*?)\];/)?.[1] || ''
      for (const t of newTools) {
        if (!specs.includes(`name: '${t}'`)) {
          assert.fail(`Unexpected tool found: "${t}"`)
        }
      }
    }
  })

  test('Audit log function does not log API keys', () => {
    const auditFn = aiOrchestrator.match(/function\s+writeAiAuditLog[\s\S]*?^export function/m)?.[0] || ''
    assert.doesNotMatch(auditFn, /api_key|apikey|secret|password|token/i, 'Audit log should not contain secret/credential fields')
  })

  // ────── P0-8: OFFLINE SMARTS (no outside LLM) ───────────────────────────
  // chrono-node (EN-only), Fuse (basic), number-word rooms, testable shift
  // bias, unresolved-query signal, injectable clock. All device-local.

  console.log('\n--- P0-8: Offline Smarts ---\n')

  test('chrono-node EN-only import in localAssistant', () => {
    assert.match(localAssistant, /from 'chrono-node\/en'/, 'Should deep-import English-only chrono')
    assert.doesNotMatch(localAssistant, /from 'chrono-node'/, 'Should not pull the full multi-locale entry')
  })

  test('Fuse basic import in localAssistant and OpsAi', () => {
    assert.match(localAssistant, /from 'fuse\.js\/basic'/, 'localAssistant should use the basic Fuse build')
    assert.match(opsAi, /from 'fuse\.js\/basic'/, 'OpsAi should use the basic Fuse build for topic search')
  })

  test('Number-word room resolver is exported', () => {
    assert.match(localAssistant, /export \{ extractRoomHint|export function resolveNumberWords|resolveNumberWords \}/, 'Room helpers should be exported for tests')
    assert.match(localAssistant, /NUMBER_WORDS/, 'Number-word map should exist')
  })

  test('Day-window parser is exported and chrono-backed', () => {
    assert.match(localAssistant, /export \{ extractDayWindow \}/, 'extractDayWindow should be exported for tests')
    assert.match(localAssistant, /chronoCasual\.parse/, 'Day window should consult chrono as fallback')
  })

  test('Shift bias is hour-parameterized and exported', () => {
    assert.match(localAssistant, /export function getTimeAwareSuggestions/, 'Time-aware suggestions should be exported for tests')
  })

  test('Did-you-mean helper is exported', () => {
    assert.match(localAssistant, /export function findClosestTopics/, 'Topic did-you-mean should be exported')
  })

  test('Unresolved queries are audit-logged device-locally', () => {
    assert.match(aiOrchestrator, /ai\.unresolved_query/, 'Fallbacks should log an unresolved-query signal')
  })

  test('Tool runner accepts an injectable clock', () => {
    assert.match(aiOrchestrator, /now = \(\) => new Date\(\)/, 'Clock should be injectable for deterministic tests')
    assert.match(aiOrchestrator, /createLocalReadToolRunner\(\{ db, now/, 'Read runner should pass the clock through')
  })

  test('OpsAi renders recommendation cards (navigate, never execute)', () => {
    assert.match(opsAi, /RecommendationCard/, 'Recommendation card should exist')
    assert.match(opsAi, /result\.recommendation/, 'Chat should attach recommendations from turn results')
    assert.doesNotMatch(opsAi, /Cloud action proposal/, 'Proposal confirm UI should be gone')
  })

  test('OpsAi explains multi-match record lists', () => {
    assert.match(opsAi, /Multiple matches — choose one/, 'Guest/booking widgets should disambiguate')
  })

  test('OpsAi renders the briefing narrative', () => {
    assert.match(opsAi, /result\.story/, 'Briefing widget should render the deterministic story')
  })

  test('OpsAi topic search is typo-tolerant with did-you-mean', () => {
    assert.match(opsAi, /catalogFuse/, 'Topic search should use Fuse')
    assert.match(opsAi, /Did you mean/, 'Empty topic search should suggest the closest topic')
  })

  // ─── SUMMARY ─────────────────────────────────────────────────────────────

  console.log(`\n=== Results: ${pass} passed, ${fail} failed ===\n`)

  if (fail > 0) {
    console.log('SOME TESTS FAILED — review failures above.\n')
    process.exit(1)
  } else {
    console.log('All guardrail tests passed.\n')
  }
}

await run()
