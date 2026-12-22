// @ts-check
/**
 * CC24 governed test-reset execution runner (trusted main process).
 *
 * This is the single production execution path behind
 * `db.runTestDataReset`. It is extracted from domains/admin.js with all
 * backend access injected so the exact concurrent interleavings can be
 * tested with a fake counting RPC provider under plain `node --test`
 * (admin.js itself pulls in Electron-transitive modules).
 *
 * Single-use ordering is the contract:
 *   1. The preview binding is consumed SYNCHRONOUSLY (get+delete, delete
 *      result honoured) before any await — including any recheck RPC.
 *   2. Sync shape checks (actor/target/mode/days/expiry/governed flag)
 *      run against the consumed binding; failures dispatch nothing.
 *   3. Awaited rechecks (fresh counts/revision/audit identity, elevation)
 *      can only refuse; they can never resurrect the binding for a second
 *      concurrent caller, because consumption already happened.
 *   4. Exactly one governed RPC dispatch occurs, bound to a stable
 *      operation id and the server preview identity. A lost response is
 *      reconciled by receipt lookup under that same operation id — never
 *      by a second dispatch, and never under a fresh idempotency key.
 *   5. The legacy `reset_test_data` RPC is never called here.
 */
import {
  consumeResetPreviewBindingOnce,
  GOVERNED_TEST_RESET_CONTRACT_ABSENT_MESSAGE,
  isGovernedTestResetContractAbsentError,
  isResetPreviewExpired,
  validateResetPreviewBinding
} from '../../shared/testResetGuard.js'

/**
 * @typedef {{
 *   bindings: Map<string, object>,
 *   isOnline: () => boolean,
 *   getActorId: () => string|null,
 *   recheckPreview: (targetLodgeId: string, payload: Record<string, unknown>) => Promise<{counts: Record<string, number>, revision: string, auditIdentity: string}>,
 *   verifyElevation: (input: {binding: object, payload: Record<string, unknown>, actorId: string|null}) => void|Promise<void>,
 *   dispatchGovernedReset: (input: {targetLodgeId: string, payload: Record<string, unknown>, binding: object, operationId: string}) => Promise<Record<string, unknown>>,
 *   lookupReceipt: (input: {operationId: string, previewId: string|null, targetLodgeId: string, payload: Record<string, unknown>, binding: object}) => Promise<Record<string, unknown>|null>,
 *   refreshAfterCommit: (targetLodgeId: string) => Promise<'ok'|'pending'|'skipped'>,
 *   operationIdFactory: () => string,
 *   nowMs?: () => number
 * }} TestResetRunnerDeps
 */

/** @param {unknown} value @returns {string} */
function asText(value) {
  return typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value)
}

/**
 * Build the production runner. Deps are read live at call time by the
 * admin.js wiring (state.currentUser, requireAdmin, cache refresh), so a
 * long-lived runner always observes current session state.
 * @param {TestResetRunnerDeps} deps
 * @returns {(targetLodgeId: string, payload?: Record<string, unknown>) => Promise<Record<string, unknown>>}
 */
export function createTestResetRunner(deps) {
  if (!deps || !(deps.bindings instanceof Map)) throw new Error('Test reset runner requires a preview binding store')
  for (const name of ['isOnline', 'getActorId', 'recheckPreview', 'verifyElevation', 'dispatchGovernedReset', 'lookupReceipt', 'refreshAfterCommit', 'operationIdFactory']) {
    if (typeof deps[name] !== 'function') throw new Error(`Test reset runner requires ${name}()`)
  }
  const nowMs = typeof deps.nowMs === 'function' ? deps.nowMs : () => Date.now()

  return async function runTestDataReset(targetLodgeId, payload = {}) {
    // ── Synchronous prefix: no await may precede binding consumption. ──
    if (!deps.isOnline()) throw new Error('Requires internet connection')
    const bindingId = asText(payload?.preview_binding_id)
    const binding = consumeResetPreviewBindingOnce(deps.bindings, bindingId)
    if (!binding) {
      throw new Error('A current bound reset preview is required before execution. No reset was performed. Preview the impact again.')
    }
    const actorId = deps.getActorId() || null
    const mode = asText(payload?.mode) || 'full_demo_reset'
    const days = Number(payload?.days || 30)
    const syncReasons = []
    if (asText(Reflect.get(binding, 'actorId')) !== asText(actorId)) syncReasons.push('preview_actor_mismatch')
    if (asText(Reflect.get(binding, 'targetId')) !== asText(targetLodgeId)) syncReasons.push('preview_target_mismatch')
    if (asText(Reflect.get(binding, 'mode')) !== mode) syncReasons.push('preview_mode_mismatch')
    if (Number(Reflect.get(binding, 'days') || 0) !== days) syncReasons.push('preview_days_mismatch')
    if (isResetPreviewExpired(binding, nowMs())) syncReasons.push('preview_expired')
    if (syncReasons.length > 0) {
      throw new Error(`Reset preview is no longer valid (${syncReasons.join(', ')}). No reset was performed. Preview the impact again.`)
    }
    // No server preview record (pre-deployment diagnostics binding): the
    // transactional contract is absent, so execution stays unavailable.
    // Consumption already happened; dispatching the legacy RPC never does.
    const previewId = asText(Reflect.get(binding, 'previewId')) || null
    const previewDigest = asText(Reflect.get(binding, 'previewDigest')) || null
    if (Reflect.get(binding, 'governedContractAvailable') !== true || !previewId || !previewDigest) {
      throw new Error(GOVERNED_TEST_RESET_CONTRACT_ABSENT_MESSAGE)
    }
    const reason = asText(payload?.reason).trim()
    if (reason.length < 8) {
      throw new Error('A reset reason of at least 8 characters is required. No reset was performed. Preview the impact again.')
    }

    // ── Awaited rechecks: refusal-only from here on; binding is spent. ──
    const fresh = await deps.recheckPreview(targetLodgeId, payload)
    const validation = validateResetPreviewBinding({
      binding,
      actorId,
      targetId: targetLodgeId,
      mode,
      days,
      counts: fresh?.counts || {},
      revision: fresh?.revision || '',
      auditIdentity: fresh?.auditIdentity || '',
      nowMs: nowMs()
    })
    if (!validation.ok) {
      throw new Error(`Reset preview is no longer valid (${validation.reasons.join(', ')}). No reset was performed. Preview the impact again.`)
    }
    await deps.verifyElevation({ binding, payload, actorId })

    const operationId = asText(deps.operationIdFactory())
    if (!operationId) throw new Error('A stable operation identifier is required for the governed reset. No reset was performed.')
    const isCommittedResult = (/** @type {any} */ result) => result?.success === true && result.status === 'committed'
      && asText(result.operation_id) === operationId && asText(result.preview_id) === previewId
      && asText(result.preview_digest) === previewDigest

    /** @type {Record<string, unknown>} */
    let data
    let recovered = false
    try {
      data = await deps.dispatchGovernedReset({ targetLodgeId, payload, binding, operationId })
      // A missing or malformed response can follow a committed transaction.
      // Reconcile it exactly like a lost response before reporting success.
      if (!data || (data.success !== false && !isCommittedResult(data))) {
        throw new Error('Governed reset returned no explicit outcome')
      }
    } catch (error) {
      const rpcError = /** @type {{code?: unknown, message?: unknown}|null|undefined} */ (error)
      if (isGovernedTestResetContractAbsentError(rpcError)) {
        throw new Error(GOVERNED_TEST_RESET_CONTRACT_ABSENT_MESSAGE)
      }
      // Ambiguous outcome: the dispatch may have committed before the
      // response was lost. Recover the exact receipt under the SAME
      // operation id; never dispatch a second reset.
      let receipt = null
      try {
        receipt = await deps.lookupReceipt({ operationId, previewId, targetLodgeId, payload, binding })
      } catch {
        receipt = null
      }
      if (receipt && receipt.success === true && receipt.status === 'completed'
        && asText(receipt.operation_id) === operationId
        && receipt.result && typeof receipt.result === 'object'
        && isCommittedResult(receipt.result)) {
        data = receipt.result
        recovered = true
      } else {
        const detail = asText(rpcError?.message) || 'network response lost'
        throw new Error(`Test reset outcome is unknown (operation ${operationId}): ${detail}. The request may have committed; do not retry this reset. Reload the audit evidence or recover the receipt for this operation.`)
      }
    }
    if (!recovered && data?.success === false) {
      // Server-side refusal inside the governed transaction: nothing was
      // deleted (any partial work rolled back with the transaction).
      throw new Error(`${asText(data.error) || 'Could not reset test data'}. No reset was performed.`)
    }
    if (!recovered && !data) {
      throw new Error(`Test reset outcome is unknown (operation ${operationId}). Do not retry this reset; reload the audit evidence to reconcile.`)
    }

    // Post-commit cache refresh is reported, never swallowed, and never a
    // reason to re-run the reset: committed plus refresh pending.
    let cacheRefresh = 'skipped'
    try {
      cacheRefresh = asText(await deps.refreshAfterCommit(targetLodgeId)) || 'skipped'
    } catch {
      cacheRefresh = 'pending'
    }
    return {
      ...data,
      operation_id: operationId,
      preview_id: previewId,
      preview_digest: previewDigest,
      cache_refresh: cacheRefresh,
      refresh_pending: cacheRefresh === 'pending',
      recovered_from_lost_response: recovered
    }
  }
}

export { consumeResetPreviewBindingOnce }
