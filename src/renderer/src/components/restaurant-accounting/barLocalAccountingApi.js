// @ts-check
import { loadCompleteBarList } from '../../../../shared/barLocalPagination.js'

const PENDING_PREFIX = 'hpos:bar-local:accounting.account.upsert:'
const JOURNAL_PENDING_PREFIX = 'hpos:bar-local:accounting.journal.post:'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
/** @typedef {Pick<Storage, 'getItem'|'setItem'|'removeItem'>} LocalAccountingStorage */
/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const CASH_FLOW_CLASSES = ['cash', 'operating', 'investing', 'financing']

/** @typedef {{command: unknown, operation_id: string, payload: Record<string, unknown>}} LocalAccountingPendingIntentReadView */
/** @typedef {{id: string, code: string, name: string, account_type: 'asset'|'liability'|'equity'|'revenue'|'expense', is_active: boolean, version: number, balance: unknown, cash_flow_classification: string|null}} LocalAccountingAccountReadView */
/** Expected query page passed to loadCompleteBarList, which validates completeness, data arrays, scope, watermark and pagination before returning rows. @typedef {{data: unknown, complete?: boolean, scope?: Record<string, unknown>, snapshot_watermark?: number, pagination?: {has_more?: boolean, next_cursor?: string|null}}} LocalAccountingPageExpectedView */

// Neutral baseline accounts used by the original Accounting Pro setup action.
// Codes required by the local sale-to-ledger contract are included explicitly.
export const BAR_LOCAL_DEFAULT_CHART = Object.freeze([
  { code: '1000', name: 'Cash on Hand', type: 'asset', cash_flow_classification: 'cash' },
  { code: '1010', name: 'Card Clearing', type: 'asset', cash_flow_classification: 'cash' },
  { code: '1020', name: 'Bank Transfer Clearing', type: 'asset', cash_flow_classification: 'cash' },
  { code: '1030', name: 'Mobile Money Clearing', type: 'asset', cash_flow_classification: 'cash' },
  { code: '1040', name: 'External Tender Clearing', type: 'asset', cash_flow_classification: 'cash' },
  { code: '1100', name: 'Accounts Receivable', type: 'asset', cash_flow_classification: 'operating' },
  { code: '1200', name: 'Inventory', type: 'asset', cash_flow_classification: 'operating' },
  { code: '1500', name: 'Property and Equipment', type: 'asset', cash_flow_classification: 'investing' },
  { code: '2000', name: 'Accounts Payable', type: 'liability', cash_flow_classification: 'operating' },
  { code: '2100', name: 'Tax Payable', type: 'liability', cash_flow_classification: 'operating' },
  { code: '2200', name: 'Voucher Liability', type: 'liability', cash_flow_classification: 'operating' },
  { code: '2300', name: 'Tips Payable', type: 'liability', cash_flow_classification: 'operating' },
  { code: '3000', name: 'Owner Equity', type: 'equity', cash_flow_classification: 'financing' },
  { code: '3100', name: 'Retained Earnings', type: 'equity', cash_flow_classification: 'financing' },
  { code: '4000', name: 'Sales Revenue', type: 'revenue', cash_flow_classification: 'operating' },
  { code: '5000', name: 'Cost of Goods Sold', type: 'expense', cash_flow_classification: 'operating' },
  { code: '6000', name: 'Payroll Expense', type: 'expense', cash_flow_classification: 'operating' },
  { code: '6100', name: 'Utilities Expense', type: 'expense', cash_flow_classification: 'operating' },
  { code: '6200', name: 'Rent Expense', type: 'expense', cash_flow_classification: 'operating' },
  { code: '6900', name: 'Other Operating Expense', type: 'expense', cash_flow_classification: 'operating' }
])

/** @param {Window['api']['barLocal'] | null | undefined} bridge @param {{businessId?:string|null, outletId?:string|null, staffId?:string|null}} [scope] */
export function createBarLocalAccountingApi(bridge, scope = {}) {
  const businessId = typeof scope.businessId === 'string' ? scope.businessId : ''
  const outletId = typeof scope.outletId === 'string' ? scope.outletId : ''
  const staffId = typeof scope.staffId === 'string' ? scope.staffId : ''
  if (!bridge || !businessId || !outletId || !staffId) throw new Error('Local Bar accounting scope is unavailable. Sign in again before continuing.')
  const accountKey = `${PENDING_PREFIX}${businessId}:${staffId}`
  const journalKey = `${JOURNAL_PENDING_PREFIX}${businessId}:${staffId}`
  let cashFlowSupported = false
  /** @param {LocalAccountingStorage|null|undefined} storage @param {string} key @returns {LocalAccountingPendingIntentReadView | null} */
  const pending = (storage, key) => {
    try {
      const intent = JSON.parse(storage?.getItem(key) || 'null')
      return isRecord(intent) && UUID.test(String(intent.operation_id)) && isRecord(intent.payload)
        // New operation IDs are UUID strings; the persisted JSON path keeps
        // the existing String-based UUID guard and returns its original value.
        ? { command: intent.command, operation_id: /** @type {string} */ (intent.operation_id), payload: intent.payload } : null
    } catch { return null }
  }
  /** @param {LocalAccountingStorage|null|undefined} storage @param {string} key @param {unknown} command @param {Record<string, unknown>} payload @returns {Promise<unknown>} */
  const run = async (storage, key, command, payload) => {
    const saved = pending(storage, key)
    if (saved && (saved.command !== command || JSON.stringify(saved.payload) !== JSON.stringify(payload))) {
      throw new Error('A saved local accounting operation is unresolved. Retry it before making another change.')
    }
    const intent = saved || { command, operation_id: globalThis.crypto?.randomUUID?.(), payload }
    if (!UUID.test(String(intent.operation_id || ''))) throw new Error('A stable operation ID could not be created. No accounting change was submitted.')
    if (!saved) storage?.setItem(key, JSON.stringify(intent))
    const rawResult = saved
      ? await bridge.retryOperation(intent.operation_id)
      : await bridge.command({ command, operation_id: intent.operation_id, payload: intent.payload })
    const result = isRecord(rawResult) ? rawResult : null
    if (result?.outcome === 'committed_local') { storage?.removeItem(key); return result }
    if (result?.outcome === 'refused') {
      storage?.removeItem(key)
      const errorRecord = isRecord(result.error) ? result.error : null
      const message = errorRecord?.message
      throw new Error(message ? String(message) : 'The local authority refused this accounting change.')
    }
    throw new Error('The accounting result is unresolved. Retry the saved operation; do not submit it again.')
  }
  return {
    /** @returns {Promise<LocalAccountingAccountReadView[]>} */
    async list(includeInactive = true) {
      /** @type {boolean|null} */
      let featureSupport = null
      const rows = await loadCompleteBarList(async (name, filters) => {
        const result = await bridge.query(name, filters)
        if (!isRecord(result) || !isRecord(result.scope) || result.scope.business_id !== businessId || result.scope.outlet_id !== outletId
          || result.scope.actor_staff_id !== staffId) throw new Error('The accounting list belongs to another Bar session. No hosted data was used.')
        if (name === 'accounting.accounts.list') {
          const accountingFeatures = isRecord(result.accounting_features) ? result.accounting_features : null
          const pageSupport = accountingFeatures?.cash_flow_classification === true
          if (featureSupport !== null && featureSupport !== pageSupport) throw new Error('Local accounting changed while the chart was loading. Refresh before continuing.')
          featureSupport = pageSupport
        }
        // Keep raw page data unknown; loadCompleteBarList performs the actual page validation before exposing any rows.
        return /** @type {LocalAccountingPageExpectedView} */ (result)
      }, 'accounting.accounts.list', { include_inactive: includeInactive })
      cashFlowSupported = featureSupport === true
      return rows.map((row) => {
        if (!isRecord(row) || typeof row.account_code !== 'string' || typeof row.name !== 'string'
          || !['asset', 'liability', 'equity', 'revenue', 'expense'].includes(String(row.type))
          || typeof row.active !== 'boolean' || !Number.isSafeInteger(row.version) || /** @type {number} */ (row.version) < 1
          || !/^-?\d+(?:\.\d{1,2})?$/.test(String(row.balance))
          || (row.parent_code !== undefined && row.parent_code !== null
            && (typeof row.parent_code !== 'string' || !/^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$/.test(row.parent_code)))
          || (row.description !== undefined && row.description !== null
            && (typeof row.description !== 'string' || row.description.length > 500))
          || (row.cash_flow_classification !== undefined && row.cash_flow_classification !== null
            && !CASH_FLOW_CLASSES.includes(String(row.cash_flow_classification)))) throw new Error('The local chart of accounts returned an invalid account.')
        // The row checks above plus the local table constraints establish these fields. Return their existing values unchanged.
        return { id: row.account_code, code: row.account_code, name: row.name, account_type: /** @type {'asset'|'liability'|'equity'|'revenue'|'expense'} */ (row.type),
          is_active: row.active, version: /** @type {number} */ (row.version), balance: row.balance,
          parent_code: /** @type {string|null} */ (row.parent_code || null),
          description: /** @type {string|null} */ (row.description || null),
          cash_flow_classification: /** @type {string|null} */ (row.cash_flow_classification || null) }
      })
    },
    /** @param {LocalAccountingStorage|null|undefined} storage @param {{code?:unknown,name?:unknown,type?:unknown,active?:unknown,expected_version?:unknown,cash_flow_classification?:unknown,parent_code?:unknown,parent_id?:unknown,parentId?:unknown,description?:unknown}} account */
    save(storage, account) {
      // A1: parent_code/description round-trip through the typed contract
      // (0271). Absent keys preserve stored values on update; explicit
      // null clears. Parent existence/type/cycle are enforced in SQL.
      const hasParent = ['parent_code', 'parent_id', 'parentId'].some((key) => account && Object.prototype.hasOwnProperty.call(account, key))
      const rawParent = hasParent ? (account?.parent_code ?? account?.parent_id ?? account?.parentId) : undefined
      const parentCode = rawParent === null || rawParent === undefined || String(rawParent).trim() === ''
        ? null
        : String(rawParent).trim()
      const hasDescription = !!account && Object.prototype.hasOwnProperty.call(account, 'description')
      const description = hasDescription
        ? (account?.description === null || account?.description === undefined ? null : String(account.description).trim())
        : undefined
      const code = typeof account?.code === 'string' ? account.code.trim() : ''
      const name = typeof account?.name === 'string' ? account.name.trim() : ''
      const type = typeof account?.type === 'string' ? account.type : ''
      const active = account?.active !== false
      const expectedVersion = account?.expected_version
      const classification = account?.cash_flow_classification
      if (!code || !name || !['asset', 'liability', 'equity', 'revenue', 'expense'].includes(type)
        || (hasParent && parentCode !== null && !/^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$/.test(parentCode))
        || (hasDescription && description !== null && description.length > 500)
        || (expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || /** @type {number} */ (expectedVersion) < 1))
        || (classification !== undefined && classification !== null && (typeof classification !== 'string' || !CASH_FLOW_CLASSES.includes(classification)))) {
        throw new Error('Enter a valid account code, name and type before saving.')
      }
      if (classification !== undefined && !cashFlowSupported) throw new Error('Cash-flow classification needs a local database update. The account was not changed.')
      return run(storage, accountKey, 'accounting.account.upsert', {
        code, name, type, active, ...(expectedVersion === undefined ? {} : { expected_version: expectedVersion }),
        ...(classification === undefined ? {} : { cash_flow_classification: classification }),
        ...(hasParent ? { parent_code: parentCode } : {}),
        ...(hasDescription ? { description: description === '' ? null : description } : {})
      })
    },
    /** @param {LocalAccountingStorage|null|undefined} storage */
    async seedDefaults(storage) {
      const existing = await this.list(true)
      const existingCodes = new Set(existing.map((row) => row.code))
      let inserted = 0
      for (const account of BAR_LOCAL_DEFAULT_CHART) {
        if (existingCodes.has(account.code)) continue
        const { cash_flow_classification: classification, ...baseAccount } = account
        await this.save(storage, { ...baseAccount, active: true, ...(cashFlowSupported ? { cash_flow_classification: classification } : {}) })
        existingCodes.add(account.code)
        inserted += 1
      }
      return { inserted, skipped: BAR_LOCAL_DEFAULT_CHART.length - inserted }
    },
    /** @param {LocalAccountingStorage|null|undefined} storage @param {{amount?:unknown,account_code?:unknown,account_type?:unknown,equity_code?:unknown,entry_date?:unknown,evidence_ref?:unknown}} input */
    postOpening(storage, input) {
      const amount = typeof input?.amount === 'string' ? input.amount.trim() : ''
      if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) throw new Error('Enter a positive opening amount with no more than two decimal places.')
      const [whole, fraction = ''] = amount.split('.')
      const amountExact = `${whole}.${fraction.padEnd(2, '0')}`
      const account = typeof input?.account_code === 'string' ? input.account_code : ''
      const accountType = typeof input?.account_type === 'string' ? input.account_type : ''
      const equity = typeof input?.equity_code === 'string' ? input.equity_code : ''
      const entryDate = typeof input?.entry_date === 'string' ? input.entry_date : ''
      if (!account || !equity || account === equity || !['asset', 'liability', 'equity', 'revenue', 'expense'].includes(accountType) || !/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) throw new Error('Choose two different active accounts, a valid account type and a valid entry date.')
      const debitNormal = ['asset', 'expense'].includes(accountType)
      const evidence = typeof input?.evidence_ref === 'string' ? input.evidence_ref.trim() : ''
      if (!evidence) throw new Error('Enter the source document reference for independent approval.')
      return run(storage, journalKey, 'accounting.manual.submit', {
        entry_date: entryDate, description: 'Opening balance', evidence_ref: evidence, reference_number: null,
        lines: [
          { account_id: account, debit: debitNormal ? amountExact : '0.00', credit: debitNormal ? '0.00' : amountExact, memo: 'Opening balance' },
          { account_id: equity, debit: debitNormal ? '0.00' : amountExact, credit: debitNormal ? amountExact : '0.00', memo: 'Opening balance equity offset' }
        ]
      })
    },
    /** @param {LocalAccountingStorage|null|undefined} storage */
    retry(storage) {
      const savedAccount = pending(storage, accountKey)
      if (savedAccount) {
        if (savedAccount.payload.cash_flow_classification !== undefined && !cashFlowSupported) {
          throw new Error('This saved operation needs the local cash-flow database update. Keep it saved and retry after the update is installed.')
        }
        return run(storage, accountKey, savedAccount.command, savedAccount.payload)
      }
      const savedJournal = pending(storage, journalKey)
      if (savedJournal) return run(storage, journalKey, savedJournal.command, savedJournal.payload)
      throw new Error('There is no saved local accounting operation to retry.')
    },
    /** @param {LocalAccountingStorage|null|undefined} storage */
    hasPending(storage) { return pending(storage, accountKey) || pending(storage, journalKey) },
    supportsCashFlow() { return cashFlowSupported }
  }
}
