// @ts-check

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const MONEY = /^-?\d+(?:\.\d{1,2})?$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function validateScope(result, scope) {
  if (result?.complete !== true || !Number.isSafeInteger(result.snapshot_watermark)
    || !isRecord(result.scope) || result.scope.business_id !== scope.businessId
    || result.scope.outlet_id !== scope.outletId || result.scope.actor_staff_id !== scope.staffId) {
    throw new Error('The local ledger snapshot is incomplete or belongs to another Bar session. Refresh before relying on it.')
  }
}

function validateLedgerPage(result, scope) {
  validateScope(result, scope)
  const pagination = result.pagination
  if (!Array.isArray(result.data) || !isRecord(pagination)
    || typeof pagination.has_more !== 'boolean'
    || (pagination.has_more && (typeof pagination.next_cursor !== 'string' || !pagination.next_cursor))) {
    throw new Error('The local journal list is incomplete. Refresh before relying on it.')
  }
  const entries = result.data.map((entry) => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(String(entry.entry_date))
      || typeof entry.description !== 'string' || !Array.isArray(entry.lines)) {
      throw new Error('The local authority returned an invalid journal entry. No hosted data was used.')
    }
    const lines = entry.lines.map((line) => {
      if (!isRecord(line) || typeof line.id !== 'string' || typeof line.account_code !== 'string'
        || typeof line.account_name !== 'string' || !MONEY.test(String(line.debit)) || !MONEY.test(String(line.credit))) {
        throw new Error('The local authority returned an invalid journal line. No hosted data was used.')
      }
      return line
    })
    return { ...entry, lines }
  })
  return {
    entries,
    next_cursor: pagination.next_cursor || null,
    has_more: pagination.has_more,
    snapshot_watermark: result.snapshot_watermark
  }
}

const DRAFT_STATUSES = ['submitted', 'approved', 'posted']

function validateManualJournalDrafts(result, scope) {
  validateScope(result, scope)
  const pagination = result.pagination
  if (!Array.isArray(result.data) || !isRecord(pagination)
    || typeof pagination.has_more !== 'boolean'
    || (pagination.has_more && (typeof pagination.next_cursor !== 'string' || !pagination.next_cursor))) {
    throw new Error('The local manual journal draft list is incomplete. Refresh before relying on it.')
  }
  const seen = new Set()
  const drafts = result.data.map((row) => {
    const entryDate = row?.entry_date ?? null
    const text = (value) => (value === null || value === undefined ? '' : value)
    if (!isRecord(row) || !UUID.test(String(row.id || '')) || seen.has(row.id)
      || !DRAFT_STATUSES.includes(row.status)
      || !Number.isSafeInteger(row.version) || row.version < 1
      || (entryDate !== null && (typeof entryDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entryDate)))
      || typeof text(row.description) !== 'string'
      || typeof text(row.reference_number) !== 'string'
      || typeof text(row.evidence_ref) !== 'string'
      || !UUID.test(String(row.created_by || ''))
      || (row.approved_by !== null && row.approved_by !== undefined && !UUID.test(String(row.approved_by)))
      || (row.source_id !== undefined && row.source_id !== null && !UUID.test(String(row.source_id)))
      || (row.source_type !== undefined && row.source_type !== null && (typeof row.source_type !== 'string' || row.source_type.length > 60))
      || typeof row.created_at !== 'string' || !row.created_at) {
      throw new Error('The local authority returned an invalid manual journal draft. No hosted data was used.')
    }
    seen.add(row.id)
    return {
      ...row,
      entry_date: entryDate,
      description: text(row.description),
      reference_number: text(row.reference_number) || null,
      evidence_ref: text(row.evidence_ref),
      source_id: row.source_id ?? null,
      source_type: text(row.source_type) || null,
      approved_by: row.approved_by ?? null
    }
  })
  return {
    drafts,
    next_cursor: pagination.next_cursor || null,
    has_more: pagination.has_more,
    snapshot_watermark: result.snapshot_watermark
  }
}

function validateTrialBalance(result, scope) {
  validateScope(result, scope)
  if (!Array.isArray(result.data)) throw new Error('The local trial balance is incomplete. Refresh before relying on it.')
  const trialBalance = result.data.map((row) => {
    if (!isRecord(row) || typeof row.account_code !== 'string' || typeof row.name !== 'string'
      || !MONEY.test(String(row.debit)) || !MONEY.test(String(row.credit)) || !MONEY.test(String(row.balance))) {
      throw new Error('The local authority returned an invalid trial balance row. No hosted data was used.')
    }
    return { ...row, account_id: row.account_code, code: row.account_code,
      debit: Number(row.debit), credit: Number(row.credit), balance: Number(row.balance) }
  })
  return { trialBalance, snapshot_watermark: result.snapshot_watermark }
}

/**
 * F18: a NEW journal-reversal body must not carry both date spellings with
 * different values. The SQL resolves entry_date before the reversal_date
 * alias (0226 COALESCE order), so a conflicting pair would silently pick
 * one date. Refuse before approval/dispatch instead. Equal dates and a
 * single (or empty) field are fine. Saved intents never reach this check:
 * submitApproved returns the saved payload verbatim first, so a retry of
 * an already-saved operation is unchanged.
 * @param {Record<string, unknown>} [payload]
 */
export function assertJournalReverseDatesCompatible(payload) {
  const entryDate = typeof payload?.entry_date === 'string' ? payload.entry_date.trim() : ''
  const reversalDate = typeof payload?.reversal_date === 'string' ? payload.reversal_date.trim() : ''
  if (entryDate && reversalDate && entryDate !== reversalDate) {
    throw new Error('Conflicting reversal dates: entry_date and reversal_date disagree. No accounting change was submitted — retry with a single reversal date.')
  }
}

/** Read-only local projection for the established Accounting Pro General Ledger page. */
export function createBarLocalGeneralLedgerApi(bridge, scope = {}) {
  const resolvedScope = {
    businessId: typeof scope.businessId === 'string' ? scope.businessId : '',
    outletId: typeof scope.outletId === 'string' ? scope.outletId : '',
    staffId: typeof scope.staffId === 'string' ? scope.staffId : '',
    timezone: typeof scope.timezone === 'string' && scope.timezone.trim() ? scope.timezone.trim() : ''
  }
  if (!bridge || typeof bridge.query !== 'function' || Object.values(resolvedScope).some((value) => !value)) {
    throw new Error('The local ledger bridge and verified business, outlet and staff scope are required.')
  }

  const readLedgerPage = async (filters) => {
    const result = await bridge.query('accounting.journal_entries', {
      from: filters.from,
      to: filters.to,
      ...(filters.account_code ? { account_code: filters.account_code } : {}),
      limit: 100,
      ...(filters.cursor ? { cursor: filters.cursor } : {})
    })
    return validateLedgerPage(result, resolvedScope)
  }

  const readTrialBalance = async (filters) => {
    const result = await bridge.query('accounting.trial_balance', { from: filters.from, to: filters.to })
    return validateTrialBalance(result, resolvedScope)
  }

  const storageKeyFor = (operationKey) => `bar-local:gl:${resolvedScope.businessId}:${resolvedScope.outletId}:${resolvedScope.staffId}:${operationKey}`
  const readSavedIntent = (operationKey) => {
    const storage = globalThis.localStorage
    if (!storage || typeof storage.getItem !== 'function') return null
    try {
      const saved = JSON.parse(storage.getItem(storageKeyFor(operationKey)) || 'null')
      return isRecord(saved) ? saved : null
    } catch {
      throw new Error('Saved local accounting recovery data could not be read. Stop before retrying this operation.')
    }
  }
  // Business-timezone calendar date (F18). Returns null when the timezone is
  // unknown/invalid — callers then omit entry_date and the server resolves
  // current_business_date() inside the transaction.
  const businessToday = () => {
    if (!resolvedScope.timezone) return null
    try {
      const text = new Intl.DateTimeFormat('en-CA', { timeZone: resolvedScope.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
      return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null
    } catch { return null }
  }

  // One unresolved intent per stable operation key. The saved UUID is reused
  // by retryOperation after an uncertain reply; a second intent is never made.
  const submit = async (operationKey, command, payload) => {
    if (typeof operationKey !== 'string' || !operationKey || !isRecord(payload)) {
      throw new Error('A stable local operation key and payload are required.')
    }
    if (typeof bridge.getOpenIntents !== 'function' || typeof bridge.retryOperation !== 'function') {
      throw new Error('Local operation recovery is unavailable. No accounting change was submitted.')
    }
    const storage = globalThis.localStorage
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function') {
      throw new Error('Durable local retry storage is unavailable. No accounting change was submitted.')
    }
    const key = storageKeyFor(operationKey)
    let saved = readSavedIntent(operationKey)
    if (saved && (saved.command !== command || JSON.stringify(saved.payload) !== JSON.stringify(payload)
      || !UUID.test(String(saved.operation_id || '')))) {
      throw new Error('A saved local accounting operation has different details. Retry the original details before starting another change.')
    }
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No accounting change was submitted.')
    const pending = saved && open.find((item) => item?.operation_id === saved.operation_id)
    if (pending && pending.command !== command) {
      throw new Error('The saved local operation does not match this accounting action. Contact support before retrying.')
    }
    if (!pending && open.length) {
      throw new Error('Resolve the existing local operation in Manage before starting another accounting change.')
    }
    if (!saved) {
      const operation_id = globalThis.crypto?.randomUUID?.()
      if (!UUID.test(String(operation_id || ''))) throw new Error('A stable local operation ID could not be created. No accounting change was submitted.')
      saved = { command, payload, operation_id }
      try { storage.setItem(key, JSON.stringify(saved)) } catch {
        throw new Error('The accounting operation could not be saved for safe retry. No change was submitted.')
      }
    }
    const result = pending ? await bridge.retryOperation(saved.operation_id)
      : await bridge.command({ command, payload, operation_id: saved.operation_id })
    if (result?.outcome === 'committed_local' || result?.outcome === 'refused') storage.removeItem(key)
    if (!['committed_local', 'refused'].includes(result?.outcome)) {
      throw Object.assign(new Error('The local accounting result is unresolved. Retry the same saved operation before continuing.'),
        { outcome: 'unknown', operationId: saved.operation_id })
    }
    return result
  }

  // Approval-bound submission (F11): the registry declares independent
  // accounting.approve approval for journal reversal and POS-order posting,
  // and the SQL consumes it. The saved intent (including approval_id) is
  // stored BEFORE dispatch so an uncertain reply replays the identical
  // operation; a saved intent always wins over a freshly built payload (F18).
  const submitApproved = async (operationKey, command, basePayload, approverPin) => {
    const saved = readSavedIntent(operationKey)
    if (saved && saved.command === command && isRecord(saved.payload) && UUID.test(String(saved.operation_id || ''))) {
      const { approval_id: _savedApproval, ...savedBase } = saved.payload
      if (JSON.stringify(savedBase) === JSON.stringify(basePayload)) {
        return submit(operationKey, command, saved.payload)
      }
      throw new Error('A saved local accounting operation has different details. Retry the original details before starting another change.')
    }
    // New intent only (the saved branch above already returned): refuse a
    // reversal body whose entry_date and reversal_date disagree (F18).
    assertJournalReverseDatesCompatible(basePayload)
    const pin = String(approverPin || '').trim()
    if (!pin) throw new Error('An approver PIN is required: a different operator with accounting.approve must approve this action.')
    if (typeof bridge.requestApprovalForCommand !== 'function') {
      throw new Error('Manager approval is unavailable on this till. Update the Bar app before posting accounting changes.')
    }
    const operation_id = globalThis.crypto?.randomUUID?.()
    if (!UUID.test(String(operation_id || ''))) throw new Error('A stable local operation ID could not be created. No accounting change was submitted.')
    const approval = await bridge.requestApprovalForCommand({ command, payload: basePayload, pin, operation_id })
    const approvalId = approval?.approval_id
    if (!UUID.test(String(approvalId || ''))) throw new Error('The manager approval could not be verified. No accounting change was submitted.')
    const payload = { ...basePayload, approval_id: approvalId }
    const storage = globalThis.localStorage
    if (!storage || typeof storage.setItem !== 'function') {
      throw new Error('Durable local retry storage is unavailable. No accounting change was submitted.')
    }
    try { storage.setItem(storageKeyFor(operationKey), JSON.stringify({ command, payload, operation_id })) }
    catch { throw new Error('The accounting operation could not be saved for safe retry. No change was submitted.') }
    return submit(operationKey, command, payload)
  }

  return {
    async loadFirstPage(filters) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const [ledger, balance] = await Promise.all([readLedgerPage(filters), readTrialBalance(filters)])
        if (ledger.snapshot_watermark === balance.snapshot_watermark) {
          return { ...ledger, trialBalance: balance.trialBalance }
        }
      }
      throw new Error('The ledger changed while its totals were loading. Refresh to read one consistent snapshot.')
    },
    readNextPage: readLedgerPage,
    async listDrafts(filters = {}) {
      const status = typeof filters.status === 'string' && filters.status.trim() ? filters.status.trim() : null
      if (status && !DRAFT_STATUSES.includes(status)) {
        throw new Error('Choose a manual journal draft status of submitted, approved or posted.')
      }
      const search = typeof filters.search === 'string' && filters.search.trim() ? filters.search.trim() : null
      if (search && search.length > 200) throw new Error('Shorten the manual journal draft search.')
      if (filters.from && !/^\d{4}-\d{2}-\d{2}$/.test(filters.from)) throw new Error('Enter a valid draft entry start date.')
      if (filters.to && !/^\d{4}-\d{2}-\d{2}$/.test(filters.to)) throw new Error('Enter a valid draft entry end date.')
      if (filters.from && filters.to && filters.to < filters.from) {
        throw new Error('The draft entry end date cannot be before its start date.')
      }
      const result = await bridge.query('accounting.manual_journal_drafts', {
        ...(status ? { status } : {}),
        ...(search ? { search } : {}),
        ...(filters.from ? { from: filters.from } : {}),
        ...(filters.to ? { to: filters.to } : {}),
        ...(filters.entry_date_from ? { entry_date_from: filters.entry_date_from } : {}),
        ...(filters.entry_date_to ? { entry_date_to: filters.entry_date_to } : {}),
        limit: filters.limit ?? 50,
        ...(filters.cursor ? { cursor: filters.cursor } : {})
      })
      return validateManualJournalDrafts(result, resolvedScope)
    },
    async loadAll(filters) {
      const entries = []
      const ids = new Set()
      const cursors = new Set()
      let cursor = null
      let watermark = null
      for (let page = 0; page < 200; page += 1) {
        const result = await readLedgerPage({ ...filters, ...(cursor ? { cursor } : {}) })
        if (watermark !== null && result.snapshot_watermark !== watermark) {
          throw new Error('The local ledger changed while the export was loading. Retry after refreshing.')
        }
        watermark = result.snapshot_watermark
        for (const entry of result.entries) {
          if (ids.has(entry.id)) throw new Error('The local ledger export contains a duplicate journal.')
          ids.add(entry.id)
          entries.push(entry)
        }
        if (!result.has_more) return { entries, snapshot_watermark: watermark }
        cursor = result.next_cursor
        if (!cursor || cursors.has(cursor) || result.entries.length === 0) {
          throw new Error('The local ledger export pagination is invalid. Retry after refreshing.')
        }
        cursors.add(cursor)
      }
      throw new Error('The local ledger export exceeds the safe page limit. Narrow the date range and retry.')
    },
    async reverse(entry, reason, operationKey, approverPin) {
      if (!UUID.test(String(entry?.id || ''))) throw new Error('Refresh the journal list before reversing an entry.')
      const text = String(reason || '').trim()
      if (text.length < 8 || text.length > 500) throw new Error('Enter a reversal reason of at least eight characters.')
      // F18: a saved intent replays verbatim (its original date); only a new
      // intent computes a date, in the business timezone — omitted when the
      // timezone is unknown so the server resolves the business date.
      const saved = readSavedIntent(operationKey)
      if (saved?.command === 'accounting.journal.reverse' && isRecord(saved.payload) && saved.payload.entry_id === entry.id) {
        return submit(operationKey, 'accounting.journal.reverse', saved.payload)
      }
      const entryDate = businessToday()
      const basePayload = { entry_id: entry.id, reason: text, ...(entryDate ? { entry_date: entryDate } : {}) }
      return submitApproved(operationKey, 'accounting.journal.reverse', basePayload, approverPin)
    },
    async listMappings() {
      const result = await bridge.query('accounting.pos_mappings', {})
      validateScope(result, resolvedScope)
      if (!Array.isArray(result.data)) throw new Error('The local POS mapping list is incomplete. Refresh before relying on it.')
      const seen = new Set()
      return result.data.map((row) => {
        if (!isRecord(row) || !UUID.test(String(row.id || '')) || seen.has(row.id)
          || typeof row.mapping_type !== 'string' || typeof row.source_key !== 'string'
          || typeof row.account_code !== 'string' || !Number.isSafeInteger(row.version)) {
          throw new Error('The local authority returned an invalid POS mapping. No hosted data was used.')
        }
        seen.add(row.id)
        return { ...row, accountId: row.account_code, mappingType: row.mapping_type, sourceKey: row.source_key }
      })
    },
    saveMapping(mapping, operationKey) {
      const mappingType = String(mapping?.mappingType || '')
      const sourceKey = String(mapping?.sourceKey || '').trim()
      const accountCode = String(mapping?.accountId || '').trim()
      const validCompCostSource = mappingType === 'comp_cost'
        && ['cogs', 'inventory'].includes(sourceKey.toLowerCase())
      if (!(['category', 'tender', 'discount', 'tax', 'tips'].includes(mappingType) || validCompCostSource)
        || sourceKey.length < 1 || sourceKey.length > 80 || !accountCode) {
        throw new Error('Choose a mapping type, a source key and an active ledger account.')
      }
      const payload = { mapping_type: mappingType, source_key: mappingType === 'comp_cost' ? sourceKey.toLowerCase() : sourceKey, account_code: accountCode }
      if (mapping.expectedVersion !== undefined) payload.expected_version = mapping.expectedVersion
      return submit(operationKey, 'accounting.pos_mapping.upsert', payload)
    },
    postOrder(saleId, operationKey, approverPin) {
      if (!UUID.test(String(saleId || '').trim())) throw new Error('Enter a valid POS order (sale) UUID.')
      // Saved-intent-first replay (F18), then approval-bound submission (F11).
      const saved = readSavedIntent(operationKey)
      if (saved?.command === 'accounting.pos_order.post' && isRecord(saved.payload)
        && String(saved.payload.sale_id || '').trim() === String(saleId).trim()) {
        return submit(operationKey, 'accounting.pos_order.post', saved.payload)
      }
      return submitApproved(operationKey, 'accounting.pos_order.post', { sale_id: String(saleId).trim() }, approverPin)
    }
  }
}
