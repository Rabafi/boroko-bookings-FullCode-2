// @ts-check
import { loadCompleteBarList } from '../../../../../shared/barLocalPagination.js'

/** @typedef {{query:(name:string,filters:Record<string,unknown>)=>Promise<{data:unknown,complete?:boolean,scope?:Record<string,unknown>,snapshot_watermark?:number,pagination?:{has_more?:boolean,next_cursor?:string|null}}>,command:(request:Record<string,unknown>)=>Promise<unknown>,retryOperation:(id:string)=>Promise<unknown>,getOpenIntents:()=>Promise<unknown>,getControlRecovery:(key:string)=>Promise<unknown>,setControlRecovery:(request:Record<string,unknown>)=>Promise<unknown>,clearControlRecovery:(request:Record<string,unknown>)=>Promise<unknown>}} BarLocalControlBridge */
/** @typedef {{kind:'operation',operation_id:string,command:string,payload:Record<string,unknown>}} ControlPendingOperation */
/** @typedef {{ok?:unknown,outcome?:unknown,result?:unknown,error?:{code?:unknown,message?:unknown}}} ControlCommandResult */

const INCIDENT_KEY = 'control:incident:log'
const INCIDENT_DRAFT_KEY = 'control:incident:draft'

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  return JSON.stringify(value)
}

/**
 * Local implementation for the established Bar Control board. Query results
 * must be complete and carry a single actor/business/outlet watermark.
 * Prepared recovery payloads are encrypted by main-process safeStorage before
 * dispatch; after dispatch the protected SQLite journal remains authoritative.
 * @param {{bridge:BarLocalControlBridge,businessId:string,outletId:string,randomUUID?:()=>string}} options
 */
export function createLocalHposControlApi({ bridge, businessId, outletId, randomUUID = () => crypto.randomUUID() }) {
  const assertScope = () => {
    if (!businessId || !outletId) throw new Error('Local Bar business and outlet scope must load before Control actions.')
  }
  const list = (name, filters = {}) => { assertScope(); return loadCompleteBarList((queryName, queryFilters) => bridge.query(queryName, queryFilters), name, filters) }
  const readOperation = async (key) => {
    assertScope()
    const stored = await bridge.getControlRecovery(key)
    if (stored === null || stored === undefined) return null
    if (!stored || typeof stored !== 'object' || stored.kind !== 'operation' || typeof stored.operation_id !== 'string'
        || typeof stored.command !== 'string' || !stored.payload || typeof stored.payload !== 'object' || Array.isArray(stored.payload)) {
      throw new Error('The protected Control recovery record is invalid. Do not replace it; contact the owner.')
    }
    return /** @type {ControlPendingOperation} */ (stored)
  }
  const writeOperation = (key, operation) => bridge.setControlRecovery({ key, record: operation })
  const clearOperation = (key, operationId) => bridge.clearControlRecovery({ key, operation_id: operationId })

  const dispatchSaved = async (key, operation) => {
    assertScope()
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('Saved local operations could not be checked. The original Control action is preserved and was not sent.')
    const own = open.find((intent) => intent?.operation_id === operation.operation_id)
    let result
    if (own) {
      if (own.command !== operation.command) throw new Error('The saved Control operation does not match its protected recovery record. Contact the owner before retrying.')
      result = await bridge.retryOperation(operation.operation_id)
    } else if (open.length > 0) {
      const earlier = open[0]
      throw Object.assign(new Error(`Resolve the earlier local ${earlier.command || 'operation'} (${earlier.operation_id}) first. This exact Control action is saved and will keep its original operation ID and details.`), { code: 'UNRESOLVED_OPERATION', operationId: earlier.operation_id })
    } else {
      // If no matching journal entry exists, submit the same encrypted operation
      // ID and payload. This safely recovers pre-journal refusal; server-side
      // idempotency also protects a previously committed operation.
      result = await bridge.command({ command: operation.command, operation_id: operation.operation_id, payload: operation.payload })
    }
    const envelope = /** @type {ControlCommandResult|null|undefined} */ (result)
    if (envelope?.ok === true && envelope.outcome === 'committed_local') {
      // A cleanup failure leaves an encrypted marker. Replaying the exact ID is
      // safe and must not make an already committed operation look uncommitted.
      try { await clearOperation(key, operation.operation_id) } catch {}
      return envelope.result
    }
    if (envelope?.outcome === 'refused') {
      await clearOperation(key, operation.operation_id)
      const detail = envelope.error?.message || envelope.error?.code
      throw Object.assign(new Error(String(detail || 'The local authority refused this Control operation.')), { code: envelope.error?.code || 'CONTROL_REFUSED', terminal: true })
    }
    const detail = envelope?.error?.message || envelope?.error?.code
    throw Object.assign(new Error(String(detail || 'The local result is not confirmed. Retry the saved Control operation; the original ID and payload are preserved.')), {
      code: envelope?.error?.code || 'UNKNOWN_OUTCOME', outcomeUnknown: true, operationId: operation.operation_id
    })
  }

  const execute = async (command, key, payload) => {
    assertScope()
    const existing = await readOperation(key)
    if (existing && (existing.command !== command || canonical(existing.payload) !== canonical(payload))) {
      throw Object.assign(new Error('A different Control action is already saved. Review and retry that exact action before submitting these changed details.'), {
        code: 'CONTROL_OPERATION_PENDING', operation_id: existing.operation_id
      })
    }
    const operation = existing || { kind: 'operation', operation_id: randomUUID(), command, payload }
    if (!existing) await writeOperation(key, operation)
    if (command === 'control.incident.log') {
      const draft = await getIncidentDraft()
      const draftDescription = draft && [String(draft.title || '').trim(), String(draft.description || '').trim()].filter(Boolean).join('\n')
      if (draft && draft.incident_type === payload.category && draft.severity === payload.severity
          && draftDescription === payload.description) {
        // The operation now contains the exact incident. Remove only the
        // matching draft before dispatch; if dispatch is ambiguous, the
        // protected operation remains the recovery source. Never remove a
        // separately edited draft.
        await clearIncidentDraft()
      }
    }
    return dispatchSaved(key, operation)
  }

  const getIncidentDraft = async () => {
    assertScope()
    const value = await bridge.getControlRecovery(INCIDENT_DRAFT_KEY)
    if (value == null) return null
    if (!value || typeof value !== 'object' || value.kind !== 'draft' || !value.payload || typeof value.payload !== 'object' || Array.isArray(value.payload)) {
      throw new Error('The saved incident draft could not be verified. Preserve it and contact the owner.')
    }
    return value.payload
  }
  const saveIncidentDraft = async (payload) => {
    assertScope()
    await bridge.setControlRecovery({ key: INCIDENT_DRAFT_KEY, record: { kind: 'draft', payload } })
  }
  const clearIncidentDraft = async () => {
    assertScope()
    await bridge.clearControlRecovery({ key: INCIDENT_DRAFT_KEY })
  }
  const getPendingIncident = () => readOperation(INCIDENT_KEY)
  const retryIncident = async () => {
    const pending = await getPendingIncident()
    if (!pending || pending.command !== 'control.incident.log') throw new Error('There is no saved incident operation to retry.')
    return dispatchSaved(INCIDENT_KEY, pending)
  }

  return Object.freeze({
    listTemplates: () => list('control.templates.list'),
    listChecklists: (filters = {}) => list('control.checklists.list', filters),
    listIncidents: (filters = {}) => list('control.incidents.list', filters),
    startChecklist: (templateKey) => execute('control.checklist.start', `control:checklist:start:${templateKey}`, { template_key: templateKey }),
    setChecklistItem: (item) => execute('control.checklist.item.set', `control:checklist:item:${item.checklist_id}:${item.item_id}`, {
      checklist_id: item.checklist_id, item_id: item.item_id, completed: true,
      expected_version: item.expected_version, note: null
    }),
    logIncident: (payload) => execute('control.incident.log', INCIDENT_KEY, payload),
    resolveIncident: (payload) => execute('control.incident.resolve', `control:incident:resolve:${payload.incident_id}`, payload),
    getIncidentDraft, saveIncidentDraft, clearIncidentDraft,
    getPendingIncident, retryIncident,
    hasPending: async (key) => Boolean(await readOperation(key)),
  })
}
