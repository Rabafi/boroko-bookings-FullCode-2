// Local adapter for the original Accounting Pro Payroll page. Every mutation
// keeps one operation ID and payload until the authority confirms its result.
// Payout details are returned only by the audited payment export command.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/
const AMOUNT = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,4})?$/
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const C = Object.freeze({
  termsSave: 'accounting.payroll.terms.upsert', termsApprove: 'accounting.payroll.terms.approve',
  configSave: 'accounting.payroll.config.upsert', configApprove: 'accounting.payroll.config.approve',
  timeSave: 'accounting.payroll.time.upsert', timeApprove: 'accounting.payroll.time.approve',
  rosterSave: 'accounting.payroll.roster.upsert', rosterApprove: 'accounting.payroll.roster.approve',
  calculate: 'accounting.payroll.run.calculate', finalise: 'accounting.payroll_run.finalise', supersede: 'accounting.payroll.run.supersede',
  export: 'accounting.payroll.export'
})
const approvalCommands = new Set([C.termsApprove, C.configApprove, C.timeApprove, C.rosterApprove, C.finalise, C.supersede])
const knownCommands = new Set([...Object.values(C), 'accounting.payroll_run.create', 'accounting.payroll_run.prepare'])

const centsText = (value, label = 'amount') => {
  const text = String(value ?? '').trim()
  if (!AMOUNT.test(text)) throw new Error(`Enter a valid ${label} with no negative value.`)
  return text
}
const decimalText = (value, places, label) => {
  const text = centsText(value, label)
  const fraction = text.split('.')[1] || ''
  if (fraction.length > places) throw new Error(`Enter ${label} with no more than ${places} decimal places.`)
  return text
}
const validPeriod = (start, end) => DATE.test(String(start || '')) && DATE.test(String(end || '')) && end >= start

/**
 * Payroll review exceptions (W12c) derived only from an already-verified
 * snapshot: workspace employees, the period roster rows (watermark-checked
 * by the caller), pay terms and time inputs from the same workspace load.
 * Latest roster version per employee wins, mirroring the roster summary.
 * Returns null when the snapshot shape or period cannot prove anything.
 * Exceptions carry employee identity and reason only — never pay amounts,
 * bank details or performance data.
 */
export function derivePayrollReviewExceptions(input) {
  const { employees, rosterRows, terms, timeInputs, periodStart, periodEnd } = input || {}
  if (!Array.isArray(employees) || !Array.isArray(rosterRows) || !Array.isArray(terms)
    || !Array.isArray(timeInputs) || !validPeriod(String(periodStart || ''), String(periodEnd || ''))) return null
  const start = String(periodStart), end = String(periodEnd)
  const latest = new Map()
  for (const row of rosterRows) {
    if (!isRecord(row) || typeof row.staff_id !== 'string' || !row.staff_id || !Number.isSafeInteger(row.version)) continue
    const current = latest.get(row.staff_id)
    if (!current || row.version > current.version) latest.set(row.staff_id, row)
  }
  const coversPeriod = (row) => row.effective_from <= start && (!row.effective_to || row.effective_to >= end)
  const exceptions = []
  const push = (employee, kind, reason, action) => exceptions.push({
    key: `${employee.id}:${kind}`, staff_id: employee.id,
    employee_name: typeof employee.name === 'string' && employee.name ? employee.name : 'Unknown employee',
    kind, reason, action
  })
  for (const employee of employees) {
    if (!isRecord(employee) || typeof employee.id !== 'string' || !employee.id) continue
    const record = latest.get(employee.id) || null
    if (!record || record.status === 'superseded') {
      push(employee, 'missing_roster_decision', 'No roster decision for this period', { type: 'roster', label: 'Decide' })
      continue
    }
    if (record.status === 'pending') {
      push(employee, 'pending_roster_approval', 'Roster decision is awaiting independent approval',
        { type: 'roster_approve', label: 'Approve', record_id: record.id ?? null })
      continue
    }
    if (record.status !== 'approved') {
      push(employee, 'missing_roster_decision', 'No roster decision for this period', { type: 'roster', label: 'Decide' })
      continue
    }
    if (record.disposition !== 'included') continue
    const approvedTerms = terms.filter((row) => isRecord(row) && row.staff_id === employee.id
      && row.status === 'approved' && coversPeriod(row))
    if (approvedTerms.length === 0) {
      const pendingTerms = terms.filter((row) => isRecord(row) && row.staff_id === employee.id
        && row.status === 'pending' && coversPeriod(row))
      if (pendingTerms.length === 1) {
        push(employee, 'missing_approved_terms', 'Included in payroll but no approved pay terms cover this period — a pay terms version is awaiting independent approval',
          { type: 'terms_approve', label: 'Approve pay terms', record_id: pendingTerms[0].id ?? null })
      } else {
        push(employee, 'missing_approved_terms', 'Included in payroll but no approved pay terms cover this period',
          { type: 'terms', label: 'Add pay terms' })
      }
    } else if (approvedTerms.length > 1) {
      push(employee, 'multiple_approved_terms', 'Included in payroll but more than one approved pay terms version covers this period',
        { type: 'terms', label: 'Review pay terms' })
    }
    const approvedTime = timeInputs.filter((row) => isRecord(row) && row.staff_id === employee.id
      && row.status === 'approved' && row.period_start === start && row.period_end === end)
    if (approvedTime.length === 0) {
      const pendingTime = timeInputs.filter((row) => isRecord(row) && row.staff_id === employee.id
        && row.status === 'pending' && row.period_start === start && row.period_end === end)
      if (pendingTime.length === 1) {
        push(employee, 'missing_approved_time', 'Included in payroll but no approved hours for this period — an hours version is awaiting independent approval',
          { type: 'time_approve', label: 'Approve hours', record_id: pendingTime[0].id ?? null })
      } else {
        push(employee, 'missing_approved_time', 'Included in payroll but no approved hours for this period',
          { type: 'time', label: 'Add hours' })
      }
    } else if (approvedTime.length > 1) {
      push(employee, 'multiple_approved_time', 'Included in payroll but more than one approved hours version for this period',
        { type: 'time', label: 'Review hours' })
    }
  }
  const counts = {}
  for (const exception of exceptions) counts[exception.kind] = (counts[exception.kind] || 0) + 1
  return { exceptions, counts, total: exceptions.length }
}

/** Local adapter for the original Accounting Pro payroll page. */
export function createBarLocalPayrollApi(bridge, expectedScope) {
  const scope = {
    business_id: String(expectedScope?.businessId || ''),
    outlet_id: String(expectedScope?.outletId || ''),
    actor_staff_id: String(expectedScope?.staffId || '')
  }
  if (!bridge || typeof bridge.query !== 'function' || typeof bridge.command !== 'function'
    || Object.values(scope).some((value) => !UUID.test(value))) {
    throw new Error('Local payroll needs a verified Bar, outlet and staff session. Sign in again before continuing.')
  }
  const prefix = `bar-local:payroll:${scope.business_id}:${scope.outlet_id}:${scope.actor_staff_id}:`
  // Full payroll payloads (salary rates and bank details included) stay only
  // in memory here. Durable command payload recovery belongs to the protected
  // main-process operation journal; localStorage stores only an ID and hash.
  const inMemoryPayloads = new Map()
  const payloadHash = async (payload) => {
    if (typeof globalThis.crypto?.subtle?.digest !== 'function') throw new Error('Secure payroll recovery is unavailable. Nothing was submitted.')
    const bytes = new TextEncoder().encode(JSON.stringify(payload))
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('')
  }
  const assertScope = (result) => {
    if (!isRecord(result?.scope) || result.scope.business_id !== scope.business_id
      || result.scope.outlet_id !== scope.outlet_id || result.scope.actor_staff_id !== scope.actor_staff_id) {
      throw new Error('Local payroll data belongs to a different Bar session or outlet. No hosted data was used.')
    }
    if (result.complete !== true || !Array.isArray(result.data) || !Array.isArray(result.unavailable)
      || result.unavailable.length !== 0 || !Number.isSafeInteger(result.snapshot_watermark)
      || result.snapshot_watermark < 0 || typeof result.pagination?.has_more !== 'boolean') {
      throw new Error('The local payroll result is incomplete. Refresh before relying on it.')
    }
  }
  const validRun = (row) => isRecord(row) && UUID.test(String(row.id || ''))
    && ['draft', 'prepared', 'finalised', 'superseded'].includes(row.status)
    && Number.isSafeInteger(row.version) && row.version >= 1
    && validPeriod(String(row.period_start || ''), String(row.period_end || ''))
    && DATE.test(String(row.pay_date || '')) && row.pay_date >= row.period_end
    && ['gross_total', 'deductions_total', 'net_total'].every((key) => /^\d+(?:\.\d{1,2})$/.test(String(row[key])))
    && row.payment_status === 'external_required' && row.filing_status === 'external_required'
    && (row.snapshot_hash === null || /^[a-f0-9]{64}$/.test(String(row.snapshot_hash)))
    && (row.calculation_version === null || row.calculation_version === 'local-payroll-v1')
    && (row.journal_entry_id === null || UUID.test(String(row.journal_entry_id)))
  const pages = async (query, filters) => {
    const rows = [], ids = new Set(), cursors = new Set()
    let cursor = null, watermark = null
    for (let page = 0; page < 100; page += 1) {
      const result = await bridge.query(query, { ...filters, limit: 200, ...(cursor ? { cursor } : {}) })
      assertScope(result)
      if (watermark !== null && result.snapshot_watermark !== watermark) throw new Error('Local accounting changed while payroll was loading. Refresh before relying on it.')
      watermark = result.snapshot_watermark
      for (const row of result.data) {
        const id = row?.id ?? row?.account_code
        if (typeof id !== 'string' || !id || ids.has(id)) throw new Error('The local payroll snapshot contains an invalid or duplicated row.')
        ids.add(id); rows.push(row)
      }
      if (!result.pagination.has_more) return { rows, watermark }
      cursor = result.pagination.next_cursor
      if (typeof cursor !== 'string' || !cursor || cursors.has(cursor) || result.data.length === 0) throw new Error('Local payroll pagination is invalid. Refresh before relying on it.')
      cursors.add(cursor)
    }
    throw new Error('The local payroll snapshot exceeds the safe loading limit.')
  }
  const storageKey = (key) => `${prefix}${key}`
  const readSaved = (storage, key) => {
    try {
      const value = JSON.parse(storage?.getItem(key) || 'null')
      if (value === null) return null
      if (!isRecord(value) || !UUID.test(String(value.operation_id || '')) || !knownCommands.has(value.command)
        || typeof value.operation_key !== 'string'
        || (typeof value.payload_hash !== 'string' && (!isRecord(value.payload) || !isRecord(value.base_payload)))) throw new Error()
      return value
    } catch {
      throw new Error('Saved payroll recovery data is unreadable. Stop and contact support before starting another payroll operation.')
    }
  }
  const pending = (storage) => {
    if (!storage || typeof storage.length !== 'number' || typeof storage.key !== 'function') return null
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (typeof key === 'string' && key.startsWith(prefix)) {
        const saved = readSaved(storage, key)
        return saved ? { key, ...saved } : null
      }
    }
    return null
  }
  const checkOpen = async (operationId, expectedCommand) => {
    if (typeof bridge.getOpenIntents !== 'function' || typeof bridge.retryOperation !== 'function') {
      throw new Error('Local payroll recovery is unavailable. No change was submitted.')
    }
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No payroll change was submitted.')
    const same = open.find((item) => item?.operation_id === operationId)
    if (same && same.command !== expectedCommand) throw new Error('The saved local operation does not match this payroll action. Contact support before continuing.')
    if (!same && open.length) throw new Error('Resolve the existing local operation before starting another payroll change.')
    return Boolean(same)
  }
  const dispatch = async (storage, operationKey, command, payload, managerPin = '') => {
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') throw new Error('Local payroll recovery storage is unavailable.')
    if (!knownCommands.has(command) || !/^[a-z0-9][a-z0-9:_-]{0,160}$/i.test(operationKey)) throw new Error('The local payroll operation is invalid.')
    const key = storageKey(operationKey)
    const digest = await payloadHash(payload)
    let saved = readSaved(storage, key)
    if (saved && (saved.command !== command || saved.operation_key !== operationKey
      || (saved.payload_hash && saved.payload_hash !== digest)
      || (saved.base_payload && JSON.stringify(saved.base_payload) !== JSON.stringify(payload)))) {
      throw new Error('A saved payroll operation has different details. Retry the original operation before changing anything.')
    }
    const other = pending(storage)
    if (other && other.key !== key) throw new Error('A different payroll operation is unresolved. Retry it before starting another change.')
    if (!saved) {
      const operation_id = globalThis.crypto?.randomUUID?.()
      if (!UUID.test(String(operation_id || ''))) throw new Error('A stable local operation ID could not be created. No payroll change was submitted.')
      saved = { command, operation_id, operation_key: operationKey, payload_hash: digest }
      try { storage.setItem(key, JSON.stringify(saved)) } catch { throw new Error('Payroll could not be saved for safe retry. Nothing was submitted.') }
    }
    inMemoryPayloads.set(saved.operation_id, { command, payload })
    const alreadyOpen = await checkOpen(saved.operation_id, command)
    if (alreadyOpen) {
      const result = await bridge.retryOperation(saved.operation_id)
      if (['committed_local', 'refused'].includes(result?.outcome)) storage.removeItem(key)
      if (['committed_local', 'refused'].includes(result?.outcome)) inMemoryPayloads.delete(saved.operation_id)
      if (result?.outcome === 'committed_local' || result?.outcome === 'refused') return result
      throw new Error('The payroll result remains unresolved. Retry this same saved operation before continuing.')
    }
    // The renderer marker can survive after the protected journal has already
    // reached a terminal outcome. Ask the journal for that exact operation
    // before trying to create another intent with its ID.
    try {
      const result = await bridge.retryOperation(saved.operation_id)
      if (['committed_local', 'refused'].includes(result?.outcome)) {
        storage.removeItem(key)
        inMemoryPayloads.delete(saved.operation_id)
        return result
      }
      throw new Error('The saved payroll operation exists in the protected journal but is not terminal. Retry it before continuing.')
    } catch (error) {
      if (error?.code !== 'OPERATION_NOT_FOUND') throw error
    }
    if (approvalCommands.has(command) && !saved.approval_id) {
      if (!/^\d{4,12}$/.test(String(managerPin || ''))) throw new Error('Enter an authorized different manager PIN. No payroll approval or posting was submitted.')
      if (typeof bridge.requestApprovalForCommand !== 'function') throw new Error('Manager approval is unavailable. No payroll change was submitted.')
      const approval = await bridge.requestApprovalForCommand({ command, payload, pin: String(managerPin), operation_id: saved.operation_id })
      if (!UUID.test(String(approval?.approval_id || ''))) throw new Error('Manager approval was not confirmed. The saved payroll operation remains available for retry.')
      saved = { ...saved, approval_id: approval.approval_id }
      try { storage.setItem(key, JSON.stringify(saved)) } catch { throw new Error('The approval could not be saved for safe recovery. The payroll command was not submitted.') }
    }
    const commandPayload = approvalCommands.has(command) && saved.approval_id ? { ...payload, approval_id: saved.approval_id } : payload
    const result = await bridge.command({ command, payload: commandPayload, operation_id: saved.operation_id })
    if (['committed_local', 'refused'].includes(result?.outcome)) storage.removeItem(key)
    if (['committed_local', 'refused'].includes(result?.outcome)) inMemoryPayloads.delete(saved.operation_id)
    if (result?.outcome === 'committed_local' || result?.outcome === 'refused') return result
    throw new Error('The local payroll result is unresolved. Retry the same saved operation before starting another.')
  }

  return {
    async load() {
      const [workspace, accounts] = await Promise.all([
        bridge.query('accounting.payroll.workspace', { limit: 1 }),
        pages('accounting.accounts.list', { include_inactive: false })
      ])
      assertScope(workspace)
      if (workspace.snapshot_watermark !== accounts.watermark || workspace.data.length !== 1) {
        throw new Error('The local payroll workspace changed while it was loading. Refresh before relying on it.')
      }
      const data = workspace.data[0]
      if (!isRecord(data) || !Array.isArray(data.employees) || !Array.isArray(data.terms)
        || !/^[A-Z]{3}$/.test(String(data.business_currency || ''))
        || !Array.isArray(data.configurations) || !Array.isArray(data.time_inputs) || !Array.isArray(data.runs)) {
        throw new Error('The local payroll workspace is incomplete. No changes were made.')
      }
      if (data.employees.some((row) => !UUID.test(String(row?.id || '')) || typeof row?.name !== 'string')
        || data.runs.some((row) => !validRun(row))
        || accounts.rows.some((row) => typeof row.account_code !== 'string' || !row.account_code
          || typeof row.name !== 'string' || !['asset', 'liability', 'equity', 'revenue', 'expense'].includes(row.type)
          || row.active !== true || !Number.isSafeInteger(row.version))) {
        throw new Error('The local payroll workspace contains an invalid employee, run or account row.')
      }
      return { ...data, accounts: accounts.rows, snapshot_watermark: workspace.snapshot_watermark }
    },
    async getRoster(periodStart, periodEnd) {
      if (!validPeriod(String(periodStart || ''), String(periodEnd || ''))) throw new Error('Choose a valid payroll period before checking roster coverage.')
      const { rows, watermark } = await pages('accounting.payroll.roster', { period_start: String(periodStart), period_end: String(periodEnd) })
      if (rows.some((row) => !isRecord(row) || !UUID.test(String(row.id || '')) || !UUID.test(String(row.staff_id || ''))
        || row.period_start !== periodStart || row.period_end !== periodEnd || !Number.isSafeInteger(row.version) || row.version < 1
        || !['included', 'excluded'].includes(row.disposition) || !['pending', 'approved', 'superseded'].includes(row.status)
        || typeof row.reason !== 'string' || !UUID.test(String(row.created_by || ''))
        || (row.approved_by != null && !UUID.test(String(row.approved_by)))
        || (row.status === 'approved' && (!UUID.test(String(row.approved_by || '')) || typeof row.approved_at !== 'string')))) {
        throw new Error('The payroll roster is incomplete or invalid. Refresh before relying on it.')
      }
      return { rows, snapshot_watermark: watermark }
    },
    async getRun(runId, expectedWatermark) {
      if (!UUID.test(String(runId || ''))) throw new Error('Select a valid local payroll run.')
      const [result, rosterResult] = await Promise.all([
        bridge.query('accounting.payroll.detail', { record_id: runId, limit: 1 }),
        bridge.query('accounting.payroll.roster.snapshot', { record_id: runId, limit: 1 })
      ])
      assertScope(result); assertScope(rosterResult)
      const run = result.data[0]
      const legacy = run?.calculation_version == null
      if (result.snapshot_watermark !== expectedWatermark || rosterResult.snapshot_watermark !== expectedWatermark || result.data.length !== 1
        || run?.id !== runId || !validRun(run) || !Array.isArray(run.lines)
        || run.lines.some((line) => !isRecord(line) || (line.staff_id != null && !UUID.test(String(line.staff_id)))
          || (!legacy && !UUID.test(String(line.staff_id || ''))) || typeof line.staff_name !== 'string'
          || !/^\d+(?:\.\d{1,2})$/.test(String(line.gross))
          || !/^\d+(?:\.\d{1,2})$/.test(String(line.deductions)) || !/^\d+(?:\.\d{1,2})$/.test(String(line.net)))) {
        throw new Error('The payroll detail changed or failed its snapshot integrity check. Refresh before reviewing it.')
      }
      const rosterSnapshot = rosterResult.data[0]
      if (!isRecord(rosterSnapshot) || rosterSnapshot.payroll_run_id !== runId
        || (rosterSnapshot.roster !== null && !Array.isArray(rosterSnapshot.roster))
        || (!legacy && rosterSnapshot.roster !== null && rosterSnapshot.snapshot_hash !== run.snapshot_hash)) {
        throw new Error('The payroll roster snapshot does not match this run. Refresh before reviewing it.')
      }
      const roster = Array.isArray(rosterSnapshot.roster) ? rosterSnapshot.roster : []
      const rosterRowsValid = roster.length > 0 && roster.some((row) => isRecord(row) && row.disposition === 'included')
        && roster.every((row) => isRecord(row) && UUID.test(String(row.staff_id || ''))
          && UUID.test(String(row.disposition_id || '')) && Number.isSafeInteger(row.disposition_version)
          && ['included', 'excluded'].includes(row.disposition) && typeof row.reason === 'string'
          && UUID.test(String(row.approved_by || '')) && typeof row.approved_at === 'string'
          && (row.disposition === 'excluded' || (UUID.test(String(row.terms_id || '')) && Number.isSafeInteger(row.terms_version)
            && UUID.test(String(row.time_input_id || '')) && Number.isSafeInteger(row.time_input_version))))
      const rosterComplete = !legacy && Array.isArray(rosterSnapshot.roster) && rosterRowsValid
      if (Array.isArray(rosterSnapshot.roster) && !rosterComplete) {
        throw new Error('The payroll roster snapshot contains an incomplete employee disposition. Do not post or export this run.')
      }
      if (rosterComplete && new Set(roster.map((row) => row.staff_id)).size !== roster.length) throw new Error('The payroll roster snapshot has duplicate employees. Do not post or export this run.')
      return { ...run, roster, roster_complete: rosterComplete }
    },
    saveTerms(storage, input) {
      if (!UUID.test(String(input?.staff_id || '')) || !validPeriod(String(input?.effective_from || ''), String(input?.effective_to || input?.effective_from || ''))) throw new Error('Choose an employee and valid effective dates for these pay terms.')
      const payload = {
        staff_id: String(input.staff_id), effective_from: String(input.effective_from), effective_to: String(input.effective_to || ''),
        pay_type: String(input.pay_type), hourly_rate: decimalText(input.hourly_rate || '0', 4, 'hourly rate'),
        monthly_salary: decimalText(input.monthly_salary || '0', 2, 'monthly salary'),
        overtime_multiplier: decimalText(input.overtime_multiplier, 4, 'overtime multiplier'),
        standard_monthly_hours: decimalText(input.standard_monthly_hours, 2, 'standard monthly hours'),
        payment_reference: String(input.payment_reference || '').trim(), bank_account_name: String(input.bank_account_name || '').trim(),
        bank_account_number: String(input.bank_account_number || '').trim(), bank_branch_code: String(input.bank_branch_code || '').trim()
      }
      return dispatch(storage, `terms:${payload.staff_id}:${payload.effective_from}`, C.termsSave, payload)
    },
    approveTerms(storage, row, pin) { return dispatch(storage, `terms-approve:${row.id}:v${row.version}`, C.termsApprove, { record_id: row.id }, pin) },
    saveConfig(storage, input) {
      let tax_brackets
      try { tax_brackets = JSON.parse(String(input.tax_brackets || '')) } catch { throw new Error('Tax bands must be valid JSON supplied from your approved payroll policy.') }
      const payload = {
        jurisdiction_code: String(input.jurisdiction_code || '').trim(), rule_version: String(input.rule_version || '').trim(),
        effective_from: String(input.effective_from || ''), effective_to: String(input.effective_to || ''),
        currency: String(input.currency || '').toUpperCase(), tax_brackets,
        social_security_rate_percent: decimalText(input.social_security_rate_percent, 4, 'contribution rate'),
        pension_rate_percent: decimalText(input.pension_rate_percent, 4, 'contribution rate'),
        health_fixed_amount: decimalText(input.health_fixed_amount, 2, 'fixed deduction'),
        source_reference: String(input.source_reference || '').trim(), source_document_hash: String(input.source_document_hash || '').trim().toLowerCase()
      }
      if (!payload.jurisdiction_code || !payload.rule_version || !payload.currency || !payload.source_reference
        || !/^[a-f0-9]{64}$/.test(payload.source_document_hash)) throw new Error('Provide the policy source, document hash, rule version and currency. No default payroll rates are supplied.')
      return dispatch(storage, `config:${payload.effective_from}:${payload.rule_version}`, C.configSave, payload)
    },
    approveConfig(storage, row, pin) { return dispatch(storage, `config-approve:${row.id}:v${row.version}`, C.configApprove, { record_id: row.id }, pin) },
    saveTime(storage, input) {
      if (!UUID.test(String(input?.staff_id || '')) || !validPeriod(String(input?.period_start || ''), String(input?.period_end || ''))) throw new Error('Choose an employee and valid dates for the approved-hours input.')
      const payload = {
        staff_id: String(input.staff_id), period_start: String(input.period_start), period_end: String(input.period_end),
        regular_hours: decimalText(input.regular_hours, 2, 'regular hours'), overtime_hours: decimalText(input.overtime_hours, 2, 'overtime hours'),
        source_reference: String(input.source_reference || '').trim()
      }
      if (!payload.source_reference) throw new Error('Add a source such as an approved rota or timesheet.')
      return dispatch(storage, `time:${payload.staff_id}:${payload.period_start}:${payload.period_end}`, C.timeSave, payload)
    },
    approveTime(storage, row, pin) { return dispatch(storage, `time-approve:${row.id}:v${row.version}`, C.timeApprove, { record_id: row.id }, pin) },
    async saveRoster(storage, input) {
      if (!UUID.test(String(input?.staff_id || '')) || !validPeriod(String(input?.period_start || ''), String(input?.period_end || ''))
        || !['included', 'excluded'].includes(String(input?.disposition || ''))) throw new Error('Choose an employee, valid payroll period and included or excluded disposition.')
      const reason = String(input.reason || '').trim()
      if (reason.length < (input.disposition === 'excluded' ? 8 : 3)) throw new Error(input.disposition === 'excluded'
        ? 'Explain why this employee is excluded using at least eight characters.'
        : 'Add a source reference for this inclusion.')
      const payload = { staff_id: String(input.staff_id), period_start: String(input.period_start), period_end: String(input.period_end), disposition: String(input.disposition), reason }
      const digest = await payloadHash(payload)
      return dispatch(storage, `roster:${payload.staff_id}:${payload.period_start}:${payload.period_end}:${digest}`, C.rosterSave, payload)
    },
    approveRoster(storage, row, pin) { return dispatch(storage, `roster-approve:${row.id}:v${row.version}`, C.rosterApprove, { record_id: row.id }, pin) },
    calculate(storage, input) {
      if (!validPeriod(String(input?.period_start || ''), String(input?.period_end || ''))
        || !DATE.test(String(input?.pay_date || '')) || input.pay_date < input.period_end) throw new Error('Choose valid payroll period and pay dates.')
      const payload = {
        period_start: String(input.period_start), period_end: String(input.period_end), pay_date: String(input.pay_date),
        expense_account_code: String(input.expense_account_code || ''), payable_account_code: String(input.payable_account_code || ''),
        deductions_account_code: String(input.deductions_account_code || '')
      }
      if (!payload.expense_account_code || !payload.payable_account_code || payload.expense_account_code === payload.payable_account_code) throw new Error('Choose separate active expense and payable accounts.')
      return dispatch(storage, `calculate:${payload.period_start}:${payload.period_end}`, C.calculate, payload)
    },
    finalise(storage, run, pin) {
      if (!validRun(run) || run.roster_complete !== true || run.status !== 'prepared' || run.calculation_version !== 'local-payroll-v1' || !run.snapshot_hash) throw new Error('Review a verified complete employee roster before posting this payroll snapshot.')
      return dispatch(storage, `finalise:${run.id}:v${run.version}`, C.finalise, { payroll_run_id: run.id, expected_version: run.version }, pin)
    },
    supersede(storage, run, reason, pin) {
      if (!validRun(run) || run.status !== 'prepared' || run.journal_entry_id || !run.snapshot_hash
        || String(reason || '').trim().length < 8 || String(reason).trim().length > 500) {
        throw new Error('Select an unposted prepared run and explain why a replacement is needed.')
      }
      return dispatch(storage, `supersede:${run.id}:v${run.version}`, C.supersede,
        { payroll_run_id: run.id, expected_version: run.version, reason: String(reason).trim() }, pin)
    },
    export(storage, run, kind, reason) {
      if (!validRun(run) || run.roster_complete !== true || !['payment', 'register'].includes(kind) || String(reason || '').trim().length < 8) throw new Error('Review a verified complete employee roster and enter an audit reason before exporting payroll.')
      return dispatch(storage, `export:${kind}:${run.id}:${run.version}`, C.export,
        { payroll_run_id: run.id, export_kind: kind, reason: String(reason).trim() })
    },
    pending(storage) { return pending(storage) },
    canResume(storage, operationKey, command) {
      try {
        const saved = pending(storage)
        return saved === null || (saved.operation_key === operationKey && saved.command === command)
      } catch {
        return false
      }
    },
    async retry(storage, pin) {
      const saved = pending(storage)
      if (!saved) throw new Error('There is no saved payroll operation to retry.')
      const open = await bridge.getOpenIntents()
      if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No payroll retry was submitted.')
      const same = open.find((item) => item?.operation_id === saved.operation_id)
      if (same) {
        if (same.command !== saved.command) throw new Error('The saved payroll operation does not match the local journal. Contact support before continuing.')
        const result = await bridge.retryOperation(saved.operation_id)
        if (['committed_local', 'refused'].includes(result?.outcome)) storage.removeItem(saved.key)
        if (['committed_local', 'refused'].includes(result?.outcome)) inMemoryPayloads.delete(saved.operation_id)
        if (result?.outcome === 'committed_local' || result?.outcome === 'refused') return result
        throw new Error('The payroll result remains unresolved. Retry the same saved operation before continuing.')
      }
      if (open.length) throw new Error('Resolve the other local operation before retrying payroll.')
      try {
        const result = await bridge.retryOperation(saved.operation_id)
        if (['committed_local', 'refused'].includes(result?.outcome)) {
          storage.removeItem(saved.key)
          inMemoryPayloads.delete(saved.operation_id)
          return result
        }
        throw new Error('The saved payroll operation exists in the protected journal but is not terminal. Retry it before continuing.')
      } catch (error) {
        if (error?.code !== 'OPERATION_NOT_FOUND') throw error
      }
      const memory = inMemoryPayloads.get(saved.operation_id)
      const legacyPayload = isRecord(saved.base_payload) ? saved.base_payload : null
      if ((!memory || memory.command !== saved.command) && !legacyPayload) {
        throw new Error('The protected local journal has no pending payroll request. Re-enter the exact same details in its Payroll form to resume this operation; do not change the details or start a different payroll action.')
      }
      return dispatch(storage, saved.operation_key, saved.command, memory?.payload || legacyPayload, pin)
    }
  }
}
