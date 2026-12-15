// @ts-check
import { loadCompleteBarList } from '../../../../../shared/barLocalPagination.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * Adapter for the established Open Checks screen when Bar local authority is
 * active. Queries and mutations stay on the authenticated local Bar bridge.
 * @param {{query: (name: string, filters?: Record<string, unknown>) => Promise<any>, command?: (request: Record<string, unknown>) => Promise<any>, requestApprovalForCommand?: (request: Record<string, unknown>) => Promise<any>, retryOperation?: (id: string) => Promise<any>, getOpenIntents?: () => Promise<any>}} bridge
 * @param {{outletId?: string|null, businessId?: string|null, actorStaffId?: string|null}} [scope]
 */
export function createLocalHposOpenChecksApi(bridge, scope = {}) {
  if (!bridge || typeof bridge.query !== 'function') throw new TypeError('The local Bar query bridge is required.')
  const outletId = typeof scope.outletId === 'string' ? scope.outletId : null
  const expectedBusinessId = typeof scope.businessId === 'string' ? scope.businessId : null
  let observedScope = null

  const verifyEnvelope = (result, queryName) => {
    if (!result || result.complete !== true || typeof result.pagination?.has_more !== 'boolean'
      || !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark < 0
      || !result.scope || typeof result.scope.business_id !== 'string'
      || typeof result.scope.outlet_id !== 'string' || typeof result.scope.actor_staff_id !== 'string'
      || (outletId && result.scope.outlet_id !== outletId)
      || (expectedBusinessId && result.scope.business_id !== expectedBusinessId)
      || (scope.actorStaffId && result.scope.actor_staff_id !== scope.actorStaffId)
      || !Array.isArray(result.unavailable) || result.unavailable.length) {
      throw new Error(`The local ${queryName} result is incomplete or outside this outlet. Refresh before continuing.`)
    }
    const identity = `${result.scope.business_id}:${result.scope.outlet_id}:${result.scope.actor_staff_id}`
    if (observedScope && observedScope !== identity) throw new Error('The local Bar session changed while loading Open tabs. Refresh before continuing.')
    observedScope = identity
    return result
  }

  const getTabDetails = async (tabId) => {
    if (!UUID.test(String(tabId || ''))) throw new Error('The local tab identity is invalid. Refresh Open tabs.')
    const result = verifyEnvelope(await bridge.query('tab.get', { tab_id: tabId }), 'tab detail')
    if (result.pagination.has_more !== false) {
      throw new Error('The local tab detail is partial. Refresh before adding lines or splitting this tab.')
    }
    const tab = result.data
    if (!tab || typeof tab !== 'object' || Array.isArray(tab) || tab.tab_id !== tabId
      || !Number.isSafeInteger(Number(tab.version)) || Number(tab.version) < 1
      || !Array.isArray(tab.lines) || !Number.isSafeInteger(result.snapshot_watermark)) {
      throw new Error('The local tab detail is incomplete. Refresh before changing this tab.')
    }
    return { tab, scope: result.scope, watermark: result.snapshot_watermark }
  }

  const commandResult = (result, kind) => {
    if (result?.outcome === 'committed_local') {
      const evidence = result.result || result.receipt
      return { success: true, tab: evidence, result: evidence, outcome: 'committed_local' }
    }
    if (result?.outcome === 'refused') {
      const error = result.error || {}
      return { success: false, code: kind === 'split' ? 'invalid_split' : kind === 'merge' ? 'invalid_merge' : 'invalid_transfer', error: error.message || 'The local Bar refused this tab change.' }
    }
    if (result?.outcome === 'unknown') return { outcome: 'unknown', code: result.error?.code || 'OUTCOME_UNKNOWN', error: result.error?.message || 'The local tab-change outcome is unknown.' }
    throw new Error('The local Bar returned no authoritative tab-change outcome. Check the saved operation before trying again.')
  }

  const dispatchApproved = async ({ command, payload, operationId, pin, kind, replay }) => {
    if (!UUID.test(String(operationId || ''))) throw new Error('A stable local operation ID is required.')
    if (replay) {
      if (typeof bridge.retryOperation !== 'function') throw new Error('The saved local operation recovery service is unavailable.')
      try {
        return commandResult(await bridge.retryOperation(operationId), kind)
      } catch (error) {
        if (error?.code !== 'OPERATION_NOT_FOUND') throw error
        // The UI recovery envelope is durable before dispatch. If the process
        // stopped before the local intent journal was created, the exact
        // original payload can be sent under that same ID after fresh approval.
      }
    }
    if (!/^\d{4,12}$/.test(String(pin || '')) && replay) {
      return { success: false, code: 'LOCAL_APPROVAL_REQUIRED',
        error: 'The exact operation is not recorded by the local service. A different authorised manager must approve its first submission.' }
    }
    if (!/^\d{4,12}$/.test(String(pin || ''))) {
      throw new Error('Enter a different authorised manager’s 4–12 digit PIN to approve this change.')
    }
    if (typeof bridge.requestApprovalForCommand !== 'function' || typeof bridge.command !== 'function') {
      throw new Error('The local approval and command bridge is unavailable. No tab change was sent.')
    }
    const approval = await bridge.requestApprovalForCommand({ command, operation_id: operationId, payload, pin: String(pin) })
    if (!UUID.test(String(approval?.approval_id || ''))) throw new Error('Independent manager approval was not confirmed. No tab change was sent.')
    return commandResult(await bridge.command({ command, operation_id: operationId, payload: { ...payload, approval_id: approval.approval_id } }), kind)
  }
  const mergeKey = (tabId, localOutletId = outletId) => `hpos:bar-local:tab-merge:${localOutletId || 'session'}:${tabId}`
  const readPendingMerge = (tabId, localOutletId = outletId) => {
    try {
      const raw = globalThis.localStorage?.getItem(mergeKey(tabId, localOutletId))
      if (!raw) return null
      const value = JSON.parse(raw)
      if (!value || value.schema !== 1 || !UUID.test(String(value.operation_id || ''))
        || !value.payload || value.payload.source_tab_id !== tabId
        || !UUID.test(String(value.payload.target_tab_id || ''))
        || !Number.isSafeInteger(value.payload.source_expected_version) || value.payload.source_expected_version < 1
        || !Number.isSafeInteger(value.payload.target_expected_version) || value.payload.target_expected_version < 1) {
        throw new Error('A saved tab-merge recovery record is damaged. Keep it and ask the owner to reconcile it before merging tabs.')
      }
      return value
    } catch (error) {
      if (error?.message?.includes('damaged')) throw error
      throw new Error('The saved tab-merge recovery record could not be read. No merge was sent; check device storage.')
    }
  }
  const writePendingMerge = (tabId, value, localOutletId = outletId) => {
    try {
      globalThis.localStorage?.setItem(mergeKey(tabId, localOutletId), JSON.stringify(value))
      if (readPendingMerge(tabId, localOutletId)?.operation_id !== value.operation_id) throw new Error('read-back failed')
    } catch {
      throw new Error('The tab merge could not be saved for recovery on this device. Nothing was sent.')
    }
  }
  const listPendingMerges = () => {
    const store = globalThis.localStorage
    if (!store) throw new Error('Local merge recovery storage is unavailable. Do not start a new merge.')
    const prefix = 'hpos:bar-local:tab-merge:'
    const found = []
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index)
      if (!key?.startsWith(prefix)) continue
      const parts = key.slice(prefix.length).split(':')
      if (parts.length !== 2 || !UUID.test(parts[1])) throw new Error('A saved tab-merge recovery key is damaged. Keep it and ask the owner to reconcile it.')
      const localOutletId = parts[0] === 'session' ? null : parts[0]
      if (outletId && localOutletId !== outletId) continue
      const record = readPendingMerge(parts[1], localOutletId)
      if (record) found.push({ source_tab_id: parts[1], outlet_id: localOutletId, ...record })
    }
    return found
  }

  return {
    scope: { outletId, businessId: expectedBusinessId, actorStaffId: scope.actorStaffId || null },
    async getTabDetails(tabId) {
      return getTabDetails(tabId)
    },
    async listActiveTabs({ allowVerifiedPartial = false } = {}) {
      if (!outletId || !scope.actorStaffId) throw new Error('The authenticated local outlet and operator could not be verified. Refresh before opening tabs.')
      let completeWatermark = null
      let completeScope = null
      const rows = await loadCompleteBarList(async (name, filters) => {
        const page = await bridge.query(name, filters)
        verifyEnvelope(page, 'open-tab list')
        completeWatermark = page.snapshot_watermark
        completeScope = page.scope
        return page
      }, 'tabs.list', { status: 'open', limit: 200 })
      if (!completeScope || (expectedBusinessId && completeScope.business_id !== expectedBusinessId)
        || completeScope.outlet_id !== outletId
        || completeScope.actor_staff_id !== scope.actorStaffId
        || !Number.isSafeInteger(completeWatermark)) {
        throw new Error('The local Bar outlet or operator changed while Open tabs was loading. Refresh before continuing.')
      }
      let pendingAddTabId = null
      try {
        const workflowKey = `hpos:bar-local:tabs:${completeScope.business_id}:${completeScope.outlet_id}:${completeScope.actor_staff_id}:pending-hold`
        const raw = globalThis.localStorage?.getItem(workflowKey)
        if (raw) {
          const workflow = JSON.parse(raw)
          if (workflow?.schema === 1 && ['adding', 'addition_refused'].includes(workflow.stage)
            && UUID.test(String(workflow.tabId || ''))) pendingAddTabId = String(workflow.tabId)
        }
      } catch {
        // Keep the verified server list visible even when an optional local
        // recovery marker cannot be parsed. Mutations still validate their
        // exact server version and the adapter will fail closed on that marker.
      }
      const verifiedRows = []
      let unverifiedCount = 0
      for (const row of rows) {
        if (!row || typeof row.tab_id !== 'string' || !UUID.test(row.tab_id)
          || !Number.isSafeInteger(Number(row.version)) || Number(row.version) < 1
          || !Number.isSafeInteger(Number(row.line_count)) || Number(row.line_count) < 0
          || row.status !== 'open'
          || (typeof row.gross_total !== 'string' && typeof row.gross_total !== 'number')
          || !Number.isFinite(Number(row.gross_total)) || Number(row.gross_total) < 0) {
          unverifiedCount += 1
          continue
        }
        verifiedRows.push({
          id: row.tab_id,
          tab_id: row.tab_id,
          outlet_id: completeScope.outlet_id,
          table_name: row.table_label || null,
          tab_name: row.table_label || null,
          customer_name: row.note || null,
          waiter_id: row.owner_staff_id || null,
          waiter_name: row.owner_name || null,
          status: row.status,
          tab_version: Number(row.version),
          version: Number(row.version),
          created_at: row.opened_at,
          updated_at: row.opened_at,
          total: row.gross_total,
          financial_complete: true,
          line_count: Number(row.line_count),
          items: [],
          _pending_local_add: row.tab_id === pendingAddTabId,
          _local_scope: completeScope,
          _local_watermark: completeWatermark
        })
      }
      if (unverifiedCount > 0 && !allowVerifiedPartial) {
        throw new Error(`The local Bar returned ${unverifiedCount} open-tab record${unverifiedCount === 1 ? '' : 's'} that could not be verified. Refresh Open tabs; do not assume those checks are closed.`)
      }
      Object.defineProperty(verifiedRows, 'unverifiedCount', { value: unverifiedCount, enumerable: false })
      return verifiedRows
    },
    async listTransferTargets() {
      const rows = await loadCompleteBarList(async (name, filters) => {
        return verifyEnvelope(await bridge.query(name, filters), 'active staff list')
      }, 'staff.list')
      for (const row of rows) {
        if (!row || !UUID.test(String(row.staff_id || '')) || typeof row.display_name !== 'string' || typeof row.status !== 'string') {
          throw new Error('The authorised staff list contains an invalid record. Refresh before transferring.')
        }
      }
      return rows.filter((row) => row?.status === 'active')
        .map((row) => ({ staff_user_id: row.staff_id, staff_name: row.display_name }))
    },
    async splitTabLines(args, pin) {
      const operationId = args?.operation_id || args?.idempotency_key
      const payload = {
        source_tab_id: String(args?.source_tab_id || ''),
        expected_version: Number(args?.expected_version),
        line_ids: Array.isArray(args?.line_ids) ? args.line_ids.map(String) : [],
        table_label: typeof args?.table_label === 'string' ? args.table_label : null,
        note: typeof args?.note === 'string' ? args.note : null
      }
      if (!UUID.test(payload.source_tab_id) || !Number.isSafeInteger(payload.expected_version) || payload.expected_version < 1
        || !payload.line_ids.length || payload.line_ids.some((id) => !UUID.test(id)) || new Set(payload.line_ids).size !== payload.line_ids.length) {
        throw new Error('Select valid open tab lines and refresh before splitting.')
      }
      return dispatchApproved({ command: 'tab.split', payload, operationId, pin, kind: 'split', replay: args?.is_replay === true })
    },
    async transferTabWaiter(args, pin) {
      const operationId = args?.operation_id || args?.idempotency_key
      const payload = {
        tab_id: String(args?.tab_id || ''),
        expected_version: Number(args?.expected_tab_version),
        target_staff_id: String(args?.target_waiter_id || ''),
        reason: typeof args?.notes === 'string' ? args.notes : null
      }
      if (!UUID.test(payload.tab_id) || !UUID.test(payload.target_staff_id)
        || !Number.isSafeInteger(payload.expected_version) || payload.expected_version < 1) {
        throw new Error('Choose an active staff member and refresh the tab before transferring it.')
      }
      return dispatchApproved({ command: 'tab.transfer', payload, operationId, pin, kind: 'transfer', replay: args?.is_replay === true })
    },
    async getPendingMerge(sourceTabId, localOutletId = outletId) {
      if (!UUID.test(String(sourceTabId || ''))) throw new Error('The source tab identity is invalid.')
      return readPendingMerge(String(sourceTabId), localOutletId)
    },
    async listPendingMerges() {
      return listPendingMerges()
    },
    async mergeTabs(args, pin) {
      const sourceTabId = String(args?.source_tab_id || '')
      const localOutletId = String(args?.outlet_id || outletId || '')
      if (!UUID.test(sourceTabId) || !UUID.test(String(args?.target_tab_id || ''))
        || !UUID.test(localOutletId)) throw new Error('Choose two verified open tabs in this outlet before merging.')
      const saved = readPendingMerge(sourceTabId, localOutletId)
      let operationId = String(args?.operation_id || '')
      let payload = {
        source_tab_id: sourceTabId,
        target_tab_id: String(args.target_tab_id),
        source_expected_version: Number(args.source_expected_version),
        target_expected_version: Number(args.target_expected_version)
      }
      if (args?.is_replay === true) {
        if (!saved) throw new Error('There is no saved merge attempt to retry. Refresh Open tabs and start a new merge.')
        operationId = saved.operation_id
        payload = saved.payload
      } else if (saved) {
        if (JSON.stringify(saved.payload) !== JSON.stringify(payload)) {
          throw new Error('A previous merge for this source tab is unresolved. Retry that exact operation before starting another merge.')
        }
        operationId = saved.operation_id
      }
      if (!UUID.test(operationId) || payload.source_tab_id === payload.target_tab_id
        || !Number.isSafeInteger(payload.source_expected_version) || payload.source_expected_version < 1
        || !Number.isSafeInteger(payload.target_expected_version) || payload.target_expected_version < 1) {
        throw new Error('The two open tabs or their saved versions could not be verified.')
      }
      if (!saved && !/^\d{4,12}$/.test(String(pin || ''))) throw new Error('Enter a different authorised manager’s PIN to approve this merge.')
      if (!saved) writePendingMerge(sourceTabId, { schema: 1, operation_id: operationId, payload }, localOutletId)
      const result = await dispatchApproved({ command: 'tab.merge', payload, operationId, pin,
        kind: 'merge', replay: args?.is_replay === true || Boolean(saved) })
      if (result?.outcome === 'committed_local' || result?.code === 'invalid_merge') {
        try { globalThis.localStorage?.removeItem(mergeKey(sourceTabId, localOutletId)) }
        catch { throw new Error('The merge outcome was received, but its local recovery marker could not be cleared. Keep this record and ask the owner to reconcile it.') }
      }
      return result
    }
  }
}
