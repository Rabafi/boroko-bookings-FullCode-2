// @ts-check

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
function cents(value, field) {
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(String(value))
  if (!match) throw new Error(`The local financial statement ${field} is invalid. Refresh before relying on it.`)
  return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 100 + Number((match[3] || '').padEnd(2, '0') || 0))
}

/** Read-only financial statement projections from one complete local journal snapshot. */
export function createBarLocalBalanceSheetApi(bridge, expectedScope) {
  const scope = { business_id: String(expectedScope?.businessId || ''), outlet_id: String(expectedScope?.outletId || ''), actor_staff_id: String(expectedScope?.staffId || '') }
  if (!bridge || typeof bridge.query !== 'function' || Object.values(scope).some((value) => !UUID.test(value))) throw new Error('Local financial statements need a verified business, outlet and operator session.')

  const closePrefix = `bar-local:period-close:${scope.business_id}:${scope.outlet_id}:${scope.actor_staff_id}:`

  async function readPeriodClose(period) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(period || ''))) throw new Error('Choose one valid accounting month.')
    const result = await bridge.query('accounting.period_close.checklist', { period })
    if (!isRecord(result?.scope) || result.scope.business_id !== scope.business_id || result.scope.outlet_id !== scope.outlet_id
      || result.scope.actor_staff_id !== scope.actor_staff_id) throw new Error('The close checklist belongs to another Bar session.')
    const close = result.data
    if (result.complete !== true || !Array.isArray(result.unavailable) || result.unavailable.length !== 0
      || !Number.isSafeInteger(result.snapshot_watermark) || !isRecord(close) || close.period !== period
      || !['open', 'blocked', 'prepared', 'closed'].includes(close.status)
      || !Number.isSafeInteger(close.version) || close.version < 0
      || !isRecord(close.current_assessment) || close.current_assessment.period !== period
      || typeof close.current_assessment.ready !== 'boolean'
      || !/^[a-f0-9]{64}$/i.test(String(close.current_assessment.checklist_hash || ''))
      || !Array.isArray(close.current_assessment.checks) || !Array.isArray(close.current_assessment.blockers)
      || !Array.isArray(close.events)) throw new Error('The local period-close checklist is incomplete or invalid.')
    if (close.checklist != null && (!isRecord(close.checklist) || !Array.isArray(close.checklist.checks)
      || !Array.isArray(close.checklist.blockers) || typeof close.checklist.checklist_hash !== 'string')) {
      throw new Error('The prepared local checklist is invalid. Keep the original close record and contact support.')
    }
    return { ...close, snapshot_watermark: result.snapshot_watermark }
  }

  async function submitClose(command, payload, operationKey, managerPin = '') {
    const storage = globalThis.localStorage
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function'
      || typeof bridge.command !== 'function' || typeof bridge.getOpenIntents !== 'function' || typeof bridge.retryOperation !== 'function') {
      throw new Error('Safe local period-close recovery is unavailable. No close action was submitted.')
    }
    if (!['accounting.period_close.prepare', 'accounting.period_close.close', 'accounting.period_close.reopen'].includes(command)
      || !/^[a-z0-9][a-z0-9:_-]{0,180}$/i.test(String(operationKey || '')) || !isRecord(payload)) {
      throw new Error('The local period-close operation is invalid.')
    }
    const storageKey = `${closePrefix}${operationKey}`
    let saved
    try { saved = JSON.parse(storage.getItem(storageKey) || 'null') } catch { throw new Error('Saved period-close recovery data is unreadable. Keep it and contact support.') }
    if (saved && (saved.command !== command || saved.operation_key !== operationKey
      || JSON.stringify(saved.payload) !== JSON.stringify(payload) || !UUID.test(String(saved.operation_id || ''))
      || (saved.approval_id != null && !UUID.test(String(saved.approval_id))))) {
      throw new Error('A saved period-close operation has different details. Retry the original details before starting another close action.')
    }
    if (!saved) {
      const operation_id = globalThis.crypto?.randomUUID?.()
      if (!UUID.test(String(operation_id || ''))) throw new Error('A stable local operation ID could not be created. No close action was submitted.')
      saved = { command, operation_key: operationKey, operation_id, payload }
      try { storage.setItem(storageKey, JSON.stringify(saved)) } catch { throw new Error('The close action could not be saved for safe retry. Nothing was submitted.') }
    }
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No close action was submitted.')
    const pending = open.find((item) => item?.operation_id === saved.operation_id)
    if (pending && pending.command !== command) throw new Error('The saved local operation does not match this close action. Contact support before continuing.')
    if (!pending && open.length) throw new Error('Resolve the existing local operation before starting another period-close action.')
    if (pending) {
      const response = await bridge.retryOperation(saved.operation_id)
      if (response?.outcome === 'committed_local') { storage.removeItem(storageKey); return response }
      if (response?.outcome === 'refused') { storage.removeItem(storageKey); throw new Error(response.error?.message || 'The local authority refused this period-close action.') }
      throw new Error('The close result remains unresolved. Retry this same saved action before continuing.')
    }
    if (command !== 'accounting.period_close.prepare' && !saved.approval_id) {
      if (!/^\d{4,12}$/.test(String(managerPin || ''))) throw new Error('Enter a different authorized manager PIN. No close approval was submitted.')
      if (typeof bridge.requestApprovalForCommand !== 'function') throw new Error('Independent manager PIN approval is unavailable. No close action was submitted.')
      const proof = await bridge.requestApprovalForCommand({ command, payload, pin: String(managerPin), operation_id: saved.operation_id })
      if (!UUID.test(String(proof?.approval_id || ''))) throw new Error('Manager approval was not confirmed. Keep the saved action and retry it with an authorized PIN.')
      saved = { ...saved, approval_id: proof.approval_id }
      try { storage.setItem(storageKey, JSON.stringify(saved)) } catch { throw new Error('The approval could not be saved for safe recovery. The close command was not submitted.') }
    }
    const commandPayload = saved.approval_id ? { ...payload, approval_id: saved.approval_id } : payload
    const response = await bridge.command({ command, payload: commandPayload, operation_id: saved.operation_id })
    if (response?.outcome === 'committed_local') { storage.removeItem(storageKey); return response }
    if (response?.outcome === 'refused') { storage.removeItem(storageKey); throw new Error(response.error?.message || 'The local authority refused this period-close action.') }
    throw new Error('The close result remains unresolved. Retry this same saved action before continuing.')
  }

  async function list(name, filters) {
    const rows = [], ids = new Set(), cursors = new Set()
    let cursor = null, watermark = null
    let featureSupport = null
    for (let page = 0; page < 100; page += 1) {
      const result = await bridge.query(name, { ...filters, limit: 200, ...(cursor ? { cursor } : {}) })
      if (!isRecord(result?.scope) || result.scope.business_id !== scope.business_id || result.scope.outlet_id !== scope.outlet_id
        || result.scope.actor_staff_id !== scope.actor_staff_id) throw new Error('Local statement data belongs to another Bar session. No hosted data was used.')
      if (result.complete !== true || !Array.isArray(result.data) || !Array.isArray(result.unavailable) || result.unavailable.length
        || !Number.isSafeInteger(result.snapshot_watermark) || typeof result.pagination?.has_more !== 'boolean') throw new Error('The local financial statement snapshot is incomplete.')
      if (watermark !== null && watermark !== result.snapshot_watermark) throw new Error('Local accounting changed while the statement was loading. Refresh before relying on it.')
      watermark = result.snapshot_watermark
      if (name === 'accounting.accounts.list') {
        const pageSupport = result?.accounting_features?.cash_flow_classification === true
        if (featureSupport !== null && featureSupport !== pageSupport) throw new Error('Local accounting changed while the chart was loading. Refresh before relying on the statement.')
        featureSupport = pageSupport
      }
      for (const row of result.data) {
        const id = row?.id ?? row?.account_code
        if (!isRecord(row) || typeof id !== 'string' || !id || ids.has(id)) throw new Error('The local financial statement contains invalid or duplicate records.')
        ids.add(id); rows.push(row)
      }
      if (!result.pagination.has_more) return { rows, watermark, cashFlowSupported: featureSupport === true }
      cursor = result.pagination.next_cursor
      if (typeof cursor !== 'string' || !cursor || cursors.has(cursor) || result.data.length === 0) throw new Error('The local financial statement pagination is invalid.')
      cursors.add(cursor)
    }
    throw new Error('The local financial statement exceeded its safe paging limit.')
  }

  return {
    async getPeriodClose(period) { return readPeriodClose(period) },
    async preparePeriodClose(period) {
      return submitClose('accounting.period_close.prepare', { period }, `prepare:${period}`)
    },
    async closePeriod(period, expectedVersion, checklistHash, managerPin) {
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || !/^[a-f0-9]{64}$/i.test(String(checklistHash || ''))) throw new Error('Refresh and prepare a complete local checklist before requesting close approval.')
      return submitClose('accounting.period_close.close', { period, expected_version: expectedVersion, checklist_hash: checklistHash }, `close:${period}:${expectedVersion}:${checklistHash}`, managerPin)
    },
    async reopenPeriod(period, expectedVersion, reason, managerPin) {
      const text = String(reason || '').trim()
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || text.length < 8 || text.length > 500) throw new Error('Enter a reason of 8 to 500 characters and refresh the closed-period version before requesting approval.')
      return submitClose('accounting.period_close.reopen', { period, expected_version: expectedVersion, reason: text }, `reopen:${period}:${expectedVersion}`, managerPin)
    },
    async load(startDate, endDate) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(startDate)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(endDate)) || endDate < startDate) throw new Error('Choose a valid financial statement date range.')
      const [accountRows, journalRows] = await Promise.all([
        list('accounting.accounts.list', { include_inactive: true }),
        list('accounting.journal_entries', { from: '1970-01-01', to: endDate })
      ])
      if (accountRows.watermark !== journalRows.watermark) throw new Error('Local accounting changed while the statement was loading. Refresh before relying on it.')
      const accounts = new Map()
      for (const row of accountRows.rows) {
        const classification = row.cash_flow_classification ?? null
        if (typeof row.account_code !== 'string' || typeof row.name !== 'string'
          || !['asset', 'liability', 'equity', 'revenue', 'expense'].includes(row.type) || typeof row.active !== 'boolean'
          || (classification !== null && !['cash', 'operating', 'investing', 'financing'].includes(classification))
          || (classification === 'cash' && row.type !== 'asset')) throw new Error('The local chart of accounts is invalid for financial statements.')
        accounts.set(row.account_code, { code: row.account_code, name: row.name, type: row.type, is_active: row.active,
          cash_flow_classification: classification, id: row.account_code, balance: 0, period: 0 })
      }
      const cashFlow = { operating: 0, investing: 0, financing: 0, unclassified: 0, net_cash_change: 0, unclassified_lines: 0 }
      for (const entry of journalRows.rows) {
        if (!UUID.test(String(entry.id || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(entry.entry_date || ''))
          || entry.entry_date > endDate || !Array.isArray(entry.lines)) throw new Error('The local journal snapshot is invalid for financial statements.')
        let cashMovement = 0
        let counterpartFlow = 0
        let cashLineCount = 0
        const classifiedLines = []
        for (const line of entry.lines) {
          if (!isRecord(line) || typeof line.account_code !== 'string') throw new Error('A local journal line is invalid for financial statements.')
          const account = accounts.get(line.account_code)
          if (!account) continue
          const debit = cents(line.debit, 'journal debit'), credit = cents(line.credit, 'journal credit')
          const signed = ['liability', 'equity', 'revenue'].includes(account.type) ? credit - debit : debit - credit
          account.balance += signed
          if (entry.entry_date >= startDate && ['revenue', 'expense'].includes(account.type)) account.period += signed
          if (entry.entry_date >= startDate) {
            if (account.cash_flow_classification === 'cash') {
              cashMovement += debit - credit
              if (debit !== 0 || credit !== 0) cashLineCount += 1
            }
            else {
              const cashEffect = credit - debit
              counterpartFlow += cashEffect
              if (cashEffect !== 0) classifiedLines.push({ classification: account.cash_flow_classification, cashEffect })
            }
          }
        }
        if (entry.entry_date >= startDate && cashLineCount > 0) {
          if (cashMovement !== counterpartFlow) throw new Error('A local cash journal is not balanced against its cash accounts. Refresh before relying on the statement.')
          cashFlow.net_cash_change += cashMovement
          for (const line of classifiedLines) {
            if (line.classification === 'operating' || line.classification === 'investing' || line.classification === 'financing') {
              cashFlow[line.classification] += line.cashEffect
            } else {
              cashFlow.unclassified += line.cashEffect
              cashFlow.unclassified_lines += 1
            }
          }
        }
      }
      const project = (account, key) => ({ id: account.id, code: account.code, name: account.name, is_active: account.is_active, [key]: (account[key] / 100).toFixed(2) })
      const byType = (type, key) => [...accounts.values()].filter((account) => account.type === type).map((account) => project(account, key))
      const total = (rows, key) => rows.reduce((sum, row) => sum + cents(row[key], key), 0)
      const assets = byType('asset', 'balance'), liabilities = byType('liability', 'balance'), equity = byType('equity', 'balance')
      const revenue = byType('revenue', 'period'), expenses = byType('expense', 'period')
      const assetsTotal = total(assets, 'balance'), liabilitiesTotal = total(liabilities, 'balance'), equityTotal = total(equity, 'balance')
      const revenueTotal = total(revenue, 'period'), expenseTotal = total(expenses, 'period')
      const earnings = revenueTotal - expenseTotal, liabilitiesAndEquity = liabilitiesTotal + equityTotal + earnings
      return {
        balance_sheet: { assets, liabilities, equity, assets_total: (assetsTotal / 100).toFixed(2), liabilities_total: (liabilitiesTotal / 100).toFixed(2),
          equity_total: (equityTotal / 100).toFixed(2), current_period_earnings: (earnings / 100).toFixed(2),
          liabilities_and_equity_total: (liabilitiesAndEquity / 100).toFixed(2), difference: ((assetsTotal - liabilitiesAndEquity) / 100).toFixed(2) },
        income_statement: { revenue, expenses, revenue_total: (revenueTotal / 100).toFixed(2), expense_total: (expenseTotal / 100).toFixed(2), net_income: (earnings / 100).toFixed(2) },
        cash_flow_available: accountRows.cashFlowSupported,
        cash_flow: accountRows.cashFlowSupported ? {
          operating: (cashFlow.operating / 100).toFixed(2), investing: (cashFlow.investing / 100).toFixed(2),
          financing: (cashFlow.financing / 100).toFixed(2), unclassified: (cashFlow.unclassified / 100).toFixed(2),
          net_cash_change: (cashFlow.net_cash_change / 100).toFixed(2),
          unclassified_lines: cashFlow.unclassified_lines, complete: cashFlow.unclassified_lines === 0
        } : null,
        snapshot_watermark: accountRows.watermark
      }
    }
  }
}
