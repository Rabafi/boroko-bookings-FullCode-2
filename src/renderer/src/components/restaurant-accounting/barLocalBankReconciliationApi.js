// @ts-check
import { computeBankStatementDigest, parseBankAmountToCents, validateFrozenBankStatementIntent } from './bankStatementParser.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function cents(value, field) {
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(String(value))
  if (!match) throw new Error(`The local bank ${field} is invalid. Refresh before relying on the result.`)
  const absolute = BigInt(match[2]) * 100n + BigInt((match[3] || '').padEnd(2, '0') || '0')
  return match[1] === '-' ? -absolute : absolute
}

/** Normalize a bank reference for comparison: trim/collapse space and
 * upper-case, but never strip leading zeros. Empty stays empty and two
 * missing references never match. */
/** @param {unknown} value */
export function normalizeBankReference(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
}

/** @param {string} date YYYY-MM-DD @returns {number} epoch days or NaN */
function statementDayNumber(date) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''))
  if (!match) return NaN
  return Math.floor(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86400000)
}

/**
 * Rank exact-amount candidates (W12a): exact nonempty reference match
 * first, then smallest absolute calendar-date difference, then stable ID.
 * Adds a human `reason`. Eligibility filtering stays with the caller.
 * @param {Array<Record<string, unknown>>} candidates
 * @param {{statement_date?: unknown, external_ref?: unknown}} line
 */
export function rankBankCandidates(candidates, line) {
  const lineRef = normalizeBankReference(line?.external_ref)
  const lineDay = statementDayNumber(String(line?.statement_date || ''))
  const decorated = (Array.isArray(candidates) ? candidates : []).map((candidate) => {
    const candidateRef = normalizeBankReference(candidate?.reference)
    const referenceMatch = lineRef !== '' && candidateRef !== '' && lineRef === candidateRef
    const candidateDay = statementDayNumber(String(candidate?.entry_date || ''))
    const dayDiff = Number.isFinite(lineDay) && Number.isFinite(candidateDay) ? Math.abs(candidateDay - lineDay) : Infinity
    const signedDiff = Number.isFinite(lineDay) && Number.isFinite(candidateDay) ? candidateDay - lineDay : NaN
    const reason = referenceMatch
      ? `Same reference${signedDiff < 0 ? ` · ${signedDiff === -1 ? 'paid one day earlier' : `paid ${-signedDiff} days earlier`}` : signedDiff > 0 ? ` · ${signedDiff === 1 ? 'paid one day later' : `paid ${signedDiff} days later`}` : ''}`
      : dayDiff === 0 ? 'Same date'
      : signedDiff === -1 ? 'Paid one day earlier'
      : signedDiff === 1 ? 'Paid one day later'
      : Number.isFinite(dayDiff) ? `${dayDiff} days apart`
      : 'Date unavailable'
    return { candidate: { ...candidate, reason }, referenceMatch, dayDiff }
  })
  decorated.sort((a, b) =>
    (a.referenceMatch === b.referenceMatch ? 0 : a.referenceMatch ? -1 : 1)
    || (a.dayDiff === b.dayDiff ? 0 : a.dayDiff < b.dayDiff ? -1 : 1)
    || String(a.candidate.id).localeCompare(String(b.candidate.id)))
  return decorated.map((entry) => entry.candidate)
}

/** Adapter for the established Accounting Pro bank reconciliation page. */
export function createBarLocalBankReconciliationApi(bridge, expectedScope) {
  const scope = {
    business_id: String(expectedScope?.businessId || ''),
    outlet_id: String(expectedScope?.outletId || ''),
    actor_staff_id: String(expectedScope?.staffId || '')
  }
  if (!bridge || typeof bridge.query !== 'function' || typeof bridge.command !== 'function'
    || Object.values(scope).some((value) => !UUID.test(value))) {
    throw new Error('The local bank workspace needs a verified business, outlet and operator session.')
  }

  const query = async (name, filters) => {
    const result = await bridge.query(name, filters)
    if (!isRecord(result?.scope) || result.scope.business_id !== scope.business_id
      || result.scope.outlet_id !== scope.outlet_id || result.scope.actor_staff_id !== scope.actor_staff_id) {
      throw new Error('Local bank data belongs to another Bar session. No hosted data was used.')
    }
    return result
  }

  async function list(name, filters = {}) {
    const rows = []
    const ids = new Set()
    const cursors = new Set()
    let cursor = null
    let watermark = null
    for (let page = 0; page < 100; page += 1) {
      const result = await query(name, { ...filters, limit: 200, ...(cursor ? { cursor } : {}) })
      if (result?.complete !== true || !Array.isArray(result.data) || !Array.isArray(result.unavailable)
        || result.unavailable.length !== 0 || !Number.isSafeInteger(result.snapshot_watermark)
        || typeof result.pagination?.has_more !== 'boolean') {
        throw new Error('The local bank snapshot is incomplete. Refresh before relying on it.')
      }
      if (watermark !== null && watermark !== result.snapshot_watermark) throw new Error('Local accounting records changed while loading. Refresh before using this snapshot.')
      watermark = result.snapshot_watermark
      for (const row of result.data) {
        const id = row?.id ?? row?.account_code
        if (!isRecord(row) || typeof id !== 'string' || ids.has(id)) throw new Error('The local bank snapshot contains an invalid or duplicate record.')
        ids.add(id); rows.push(row)
      }
      if (!result.pagination.has_more) return { rows, watermark }
      cursor = result.pagination.next_cursor
      if (typeof cursor !== 'string' || !cursor || cursors.has(cursor) || result.data.length === 0) throw new Error('The local bank pagination is invalid. Refresh before relying on the list.')
      cursors.add(cursor)
    }
    throw new Error('The local bank snapshot exceeded its safe paging limit.')
  }
  const records = (kind) => list('accounting.records', { kind })

  function validateBankData(data) {
    if (!isRecord(data) || !Array.isArray(data.accounts) || !Array.isArray(data.lines)
      || !Array.isArray(data.reconciliations) || !Array.isArray(data.payments) || !Array.isArray(data.journals)) {
      throw new Error('The local bank snapshot is incomplete. Refresh before reconciling any statement line.')
    }
    const accounts = new Map()
    for (const account of data.accounts) {
      if (!isRecord(account) || !UUID.test(String(account.id || '')) || typeof account.name !== 'string'
        || typeof account.account_code !== 'string' || typeof account.active !== 'boolean'
        || !Number.isSafeInteger(account.version) || account.version < 1 || accounts.has(account.id)) {
        throw new Error('The local bank account list contains an invalid or duplicate account.')
      }
      accounts.set(account.id, account)
    }
    const reconciledLines = new Set()
    const reconciledEntries = new Set()
    const reconciledPayments = new Set()
    for (const reconciliation of data.reconciliations) {
      if (!isRecord(reconciliation) || !UUID.test(String(reconciliation.id || ''))
        || !UUID.test(String(reconciliation.statement_line_id || ''))
        || !UUID.test(String(reconciliation.bank_account_id || ''))
        || !UUID.test(String(reconciliation.operation_id || ''))
        || (reconciliation.journal_entry_id != null && !UUID.test(String(reconciliation.journal_entry_id)))
        || (reconciliation.ap_payment_id != null && !UUID.test(String(reconciliation.ap_payment_id)))
        || reconciledLines.has(reconciliation.statement_line_id)) {
        throw new Error('The local reconciliation history contains an invalid or duplicate link.')
      }
      reconciledLines.add(reconciliation.statement_line_id)
      if (reconciliation.journal_entry_id) reconciledEntries.add(reconciliation.journal_entry_id)
      if (reconciliation.ap_payment_id) reconciledPayments.add(reconciliation.ap_payment_id)
    }
    const lineIds = new Set()
    for (const line of data.lines) {
      if (!isRecord(line) || !UUID.test(String(line.id || '')) || !accounts.has(line.bank_account_id)
        || !/^\d{4}-\d{2}-\d{2}$/.test(String(line.statement_date || ''))
        || typeof line.external_ref !== 'string' || !line.external_ref.trim()
        || cents(line.amount, 'statement amount') === 0n || lineIds.has(line.id)) {
        throw new Error('The local statement list contains an invalid or duplicate row.')
      }
      lineIds.add(line.id)
    }
    for (const reconciliation of data.reconciliations) {
      const line = data.lines.find((row) => row.id === reconciliation.statement_line_id)
      if (!line || line.bank_account_id !== reconciliation.bank_account_id
        || (reconciliation.evidence_type === 'journal' && (!reconciliation.journal_entry_id || reconciliation.ap_payment_id))
        || (reconciliation.evidence_type === 'ap_payment' && (!reconciliation.ap_payment_id || !reconciliation.journal_entry_id))) {
        throw new Error('The local reconciliation links do not match their statement line and evidence type.')
      }
    }
    for (const payment of data.payments) {
      if (!isRecord(payment) || !UUID.test(String(payment.id || ''))
        || !UUID.test(String(payment.journal_entry_id || '')) || typeof payment.payment_account_code !== 'string'
        || !['posted', 'reversal'].includes(String(payment.status)) || cents(payment.amount, 'payment amount') <= 0n) {
        throw new Error('The local payable payment list contains an invalid record.')
      }
    }
    for (const entry of data.journals) {
      if (!isRecord(entry) || !UUID.test(String(entry.id || ''))
        || !/^\d{4}-\d{2}-\d{2}$/.test(String(entry.entry_date || ''))
        || typeof entry.description !== 'string' || !Array.isArray(entry.lines)) {
        throw new Error('The local journal evidence list is invalid.')
      }
      for (const line of entry.lines) {
        if (!isRecord(line) || typeof line.account_code !== 'string') throw new Error('A local journal line is invalid.')
        cents(line.debit, 'journal debit'); cents(line.credit, 'journal credit')
      }
    }
    return { accounts, reconciledLines, reconciledEntries, reconciledPayments }
  }

  const BANK_IMPORT_COMMAND = 'accounting.bank_statement.import'
  const pointerKeyFor = (/** @type {string} */ digest) =>
    `bar-local:bank:${scope.business_id}:${scope.outlet_id}:${scope.actor_staff_id}:statement-import:${digest}`
  const legacyImportPrefix = `bar-local:bank:${scope.business_id}:${scope.outlet_id}:${scope.actor_staff_id}:bank-import:`
  // Pre-hardening UI derived this key from the sanitized filename; it is only
  // ever read now to recover (or expire) those legacy plaintext payloads.
  const legacyKeyFor = (/** @type {string} */ bankAccountId, /** @type {unknown} */ fileName) =>
    `${legacyImportPrefix}${bankAccountId}:${String(fileName || 'statement').toLowerCase().replace(/[^a-z0-9:_-]+/g, '-')}`

  /** @param {{getItem:(k:string)=>string|null,setItem:(k:string,v:string)=>void,removeItem:(k:string)=>void}} storage @param {string} key */
  function readStoredRecord(storage, key) {
    let raw = null
    try { raw = storage.getItem(key) } catch { throw new Error('Saved bank recovery data could not be read. Stop before retrying this operation.') }
    if (raw == null) return null
    try {
      const parsed = JSON.parse(raw)
      if (!isRecord(parsed)) throw new Error('not a record')
      return parsed
    } catch { throw new Error('Saved bank recovery data could not be read. Stop before retrying this operation.') }
  }

  /** @param {unknown} value @returns {bigint|null} */
  function receiptCents(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return null
    try { return parseBankAmountToCents(String(value), { profile: 'point', allowNegative: true }) } catch { return null }
  }

  /**
   * Authoritative receipt check (gap 6): a committed outcome without exact
   * counts/amounts matching the reviewed totals is unresolved, never success.
   * @param {Record<string, any>} result
   * @param {{bankAccountId:string,count:number,debitCents:bigint,creditCents:bigint,signedCents:bigint}} expected
   * @param {boolean} requireAmounts
   */
  function validateImportReceipt(result, expected, requireAmounts) {
    const failReceipt = (/** @type {string} */ detail) => {
      throw Object.assign(new Error(`The local bank import receipt is incomplete or does not match the reviewed statement (${detail}). The result is unresolved — retry the same saved import before continuing; do not import it again.`), { outcome: 'unknown' })
    }
    if (!isRecord(result)) failReceipt('no result record')
    if (result.bank_account_id !== expected.bankAccountId) failReceipt('bank account mismatch')
    const imported = result.imported
    const skipped = result.skipped
    if (!Number.isSafeInteger(imported) || imported < 0 || !Number.isSafeInteger(skipped) || skipped < 0) {
      failReceipt('authoritative imported/skipped counts are missing')
    }
    if (result.line_count === undefined) failReceipt('line_count is missing')
    if (result.line_count !== imported + skipped) failReceipt('line_count disagrees with imported+skipped')
    if (result.conflicted !== undefined && result.conflicted !== 0) failReceipt('conflicted count is not zero')
    if (requireAmounts && result.conflicted !== 0) failReceipt('conflicted count is missing')
    if (imported + skipped !== expected.count) failReceipt(`imported+skipped ${imported + skipped} does not equal reviewed rows ${expected.count}`)
    const amountFields = ['imported_amount', 'skipped_amount', 'debit_total', 'credit_total', 'signed_total']
    const present = amountFields.filter((field) => result[field] !== undefined)
    if (requireAmounts && present.length !== amountFields.length) failReceipt('authoritative amounts are missing')
    if (present.length) {
      if (present.length !== amountFields.length) failReceipt('authoritative amounts are incomplete')
      const amounts = Object.fromEntries(amountFields.map((field) => [field, receiptCents(result[field])]))
      if (Object.values(amounts).some((value) => value === null)) failReceipt('an authoritative amount is malformed')
      if (amounts.debit_total !== expected.debitCents || amounts.credit_total !== expected.creditCents
        || amounts.signed_total !== expected.signedCents) failReceipt('amount totals do not match the reviewed statement')
      if (amounts.imported_amount + amounts.skipped_amount !== amounts.signed_total) {
        failReceipt('imported and skipped amounts do not add to the signed total')
      }
    }
  }

  /**
   * @param {{bank_account_id:unknown,lines:unknown}} payload
   * @returns {{bankAccountId:string,count:number,debitCents:bigint,creditCents:bigint,signedCents:bigint}}
   */
  function legacyImportExpected(payload) {
    const lines = Array.isArray(payload?.lines) ? payload.lines : []
    if (!lines.length || typeof payload?.bank_account_id !== 'string') {
      throw new Error('The saved legacy bank import payload is malformed. Stop and contact support before retrying; nothing was submitted.')
    }
    let debitCents = 0n
    let creditCents = 0n
    for (const line of lines) {
      const cents = receiptCents(line?.amount)
      if (cents === null || cents === 0n) {
        throw new Error('The saved legacy bank import payload is malformed. Stop and contact support before retrying; nothing was submitted.')
      }
      if (cents < 0n) debitCents += -cents
      else creditCents += cents
    }
    return { bankAccountId: payload.bank_account_id, count: lines.length, debitCents, creditCents, signedCents: creditCents - debitCents }
  }

  /** @param {any} storage @param {Array<Record<string, unknown>>} open */
  function expireStaleLegacyPointers(storage, open) {
    if (typeof storage?.length !== 'number' || typeof storage?.key !== 'function') return
    const openIds = new Set(open.map((item) => String(item?.operation_id || '')))
    const keys = []
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (typeof key === 'string' && key.startsWith(legacyImportPrefix)) keys.push(key)
    }
    for (const key of keys) {
      let record = null
      try { record = JSON.parse(storage.getItem(key) || 'null') } catch { record = null }
      // Only readable legacy payloads whose operation is not open expire here:
      // open operations stay recoverable, unreadable records stay for support.
      if (isRecord(record) && record.command === BANK_IMPORT_COMMAND && UUID.test(String(record.operation_id || ''))
        && !openIds.has(String(record.operation_id))) {
        storage.removeItem(key)
      }
    }
  }

  return {
    async load() {
      const [accounts, bankAccounts, lines, reconciliations, payments, journals, imports, packets, exceptions, proposals] = await Promise.all([
        list('accounting.accounts.list', { include_inactive: true }),
        records('bank_accounts'), records('bank_statement_lines'), records('bank_reconciliations'),
        records('ap_payments'), list('accounting.journal_entries', { from: '1970-01-01', to: '9999-12-31' }),
        records('bank_statement_imports'), records('bank_reconciliation_packets'),
        records('bank_exceptions'), records('bank_allocation_proposals')
      ])
      const lists = [accounts, bankAccounts, lines, reconciliations, payments, journals, imports, packets, exceptions, proposals]
      if (lists.some((result) => result.watermark !== lists[0].watermark)) throw new Error('Local accounting changed while the bank workspace was loading. Refresh before reconciling.')
      const snapshot = { accounts: bankAccounts.rows, lines: lines.rows, reconciliations: reconciliations.rows,
        payments: payments.rows, journals: journals.rows, snapshot_watermark: lists[0].watermark,
        imports: imports.rows, packets: packets.rows, exceptions: exceptions.rows, proposals: proposals.rows }
      validateBankData(snapshot)
      const ledgerAccounts = accounts.rows.map((row) => {
        if (!isRecord(row) || typeof row.account_code !== 'string' || typeof row.name !== 'string'
          || typeof row.type !== 'string' || typeof row.active !== 'boolean') throw new Error('The local chart of accounts is invalid.')
        return { id: row.account_code, code: row.account_code, name: row.name, account_type: row.type, is_active: row.active }
      })
      return { ...snapshot, ledgerAccounts }
    },
    getCandidates(snapshot, statementLineId) {
      // Ranking (W12a) is applied after collection below via rankBankCandidates.
      const { accounts, reconciledLines, reconciledEntries, reconciledPayments } = validateBankData(snapshot)
      const line = snapshot.lines.find((row) => row.id === statementLineId)
      if (!line || reconciledLines.has(statementLineId)) throw new Error('This statement line is missing or already reconciled. Refresh before continuing.')
      const account = accounts.get(line.bank_account_id)
      const target = cents(line.amount, 'statement amount')
      const candidates = []
      const payableJournalEntries = new Set(snapshot.payments.map((payment) => payment.journal_entry_id))
      for (const entry of snapshot.journals) {
        if (reconciledEntries.has(entry.id) || payableJournalEntries.has(entry.id)) continue
        const matched = entry.lines.reduce((sum, journalLine) => journalLine.account_code === account.account_code
          ? sum + cents(journalLine.debit, 'journal debit') - cents(journalLine.credit, 'journal credit') : sum, 0n)
        if (matched === target) candidates.push({ id: entry.id, type: 'journal', entry_date: entry.entry_date,
          description: entry.description, source_type: entry.source_type || 'journal', amount: line.amount,
          journal_entry_id: entry.id, reference: entry.reference || entry.external_ref || null })
      }
      if (target < 0n) {
        for (const payment of snapshot.payments) {
          if (payment.status !== 'posted' || payment.payment_account_code !== account.account_code
            || reconciledPayments.has(payment.id) || snapshot.payments.some((row) => row.reverses_payment_id === payment.id)
            || -cents(payment.amount, 'payment amount') !== target) continue
          candidates.push({ id: payment.id, type: 'ap_payment', entry_date: payment.payment_date,
            description: payment.reference || `Supplier payment ${payment.id}`, source_type: 'supplier payment',
            amount: line.amount, ap_payment_id: payment.id, reference: payment.reference || null })
        }
      }
      return rankBankCandidates(candidates, line)
    },
    async submit(command, payload, operationKey) {
      if (!['accounting.bank_account.upsert', 'accounting.bank_statement.import', 'accounting.bank.reconcile',
        'accounting.bank.reconciliation.create', 'accounting.bank.transaction.except',
        'accounting.bank.allocation.propose', 'accounting.bank.allocation.review'].includes(command)
        || !/^[a-z0-9][a-z0-9:_-]{0,180}$/i.test(String(operationKey || '')) || !isRecord(payload)) {
        throw new Error('The local bank operation is invalid and was not submitted.')
      }
      if (command === 'accounting.bank_statement.import') {
        throw new Error('Statement imports must use the frozen evidence intent (submitBankStatementImport). No bank change was submitted.')
      }
      if (typeof bridge.getOpenIntents !== 'function' || typeof bridge.retryOperation !== 'function') throw new Error('Local operation recovery is unavailable. No bank change was submitted.')
      const storage = globalThis.localStorage
      if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function') throw new Error('Durable local retry storage is unavailable. No bank change was submitted.')
      const key = `bar-local:bank:${scope.business_id}:${scope.outlet_id}:${scope.actor_staff_id}:${operationKey}`
      let saved = null
      try { saved = JSON.parse(storage.getItem(key) || 'null') } catch { throw new Error('Saved bank recovery data could not be read. Stop before retrying this operation.') }
      if (saved && (saved.command !== command || JSON.stringify(saved.payload) !== JSON.stringify(payload)
        || !UUID.test(String(saved.operation_id || '')))) throw new Error('A saved bank operation has different details. Retry the original details before starting another change.')
      const open = await bridge.getOpenIntents()
      if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No bank change was submitted.')
      const pending = saved && open.find((item) => item.operation_id === saved.operation_id)
      if (pending && pending.command !== command) throw new Error('The saved local operation does not match this bank action. Contact support before continuing.')
      if (!pending && open.length) throw new Error('Resolve the existing local operation before starting another bank change.')
      if (!saved) {
        const operation_id = globalThis.crypto?.randomUUID?.()
        if (!UUID.test(String(operation_id || ''))) throw new Error('A stable local operation ID could not be created. No bank change was submitted.')
        saved = { command, payload, operation_id }
        try { storage.setItem(key, JSON.stringify(saved)) } catch { throw new Error('The bank operation could not be saved for safe retry. No change was submitted.') }
      }
      const result = pending ? await bridge.retryOperation(saved.operation_id)
        : await bridge.command({ command, payload, operation_id: saved.operation_id })
      if (result?.outcome === 'committed_local' || result?.outcome === 'refused') storage.removeItem(key)
      if (!['committed_local', 'refused'].includes(result?.outcome)) throw new Error('The local bank result is unresolved. Retry the same saved action before continuing.')
      return result
    },
    /**
     * Submit one frozen, reviewed statement intent. The full payload is held
     * by the protected main-process operation journal (written by
     * bridge.command before dispatch and replayed verbatim by
     * bridge.retryOperation); renderer storage keeps only a non-secret
     * pointer {version,command,operation_id,digest,bank_account_id}. Legacy
     * filename-keyed plaintext payloads are recovered verbatim once, then
     * expired. The receipt is validated against the reviewed totals before
     * the pointer clears; malformed receipts stay unresolved.
     * @param {Record<string, any>} intent
     */
    async submitBankStatementImport(intent) {
      const validated = validateFrozenBankStatementIntent(intent, {
        businessId: scope.business_id,
        outletId: scope.outlet_id
      })
      const digest = await computeBankStatementDigest(intent)
      if (!/^[0-9a-f]{64}$/.test(String(intent.digest || '')) || digest !== String(intent.digest).toLowerCase()) {
        throw new Error('The reviewed statement digest does not match its contents. Review and freeze the statement again; nothing was sent.')
      }
      if (typeof bridge.command !== 'function' || typeof bridge.getOpenIntents !== 'function' || typeof bridge.retryOperation !== 'function') {
        throw new Error('Local operation recovery is unavailable. No bank change was submitted.')
      }
      const storage = globalThis.localStorage
      if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function') {
        throw new Error('Durable local retry storage is unavailable. No bank change was submitted.')
      }
      const displayName = String(intent.file_name || '').trim().slice(0, 240) || 'statement.csv'
      const payload = {
        bank_account_id: validated.bankAccountId,
        statement_hash: digest,
        file_name: displayName,
        opening_balance: validated.openingBalance,
        closing_balance: validated.closingBalance,
        lines: validated.lines.map((line) => ({
          external_ref: line.external_ref,
          statement_date: line.statement_date,
          amount: line.amount,
          description: line.description,
          debit: line.debit,
          credit: line.credit,
          balance_after: line.balance_after
        }))
      }
      const expected = {
        bankAccountId: validated.bankAccountId,
        count: validated.totals.count,
        debitCents: validated.totals.debitCents,
        creditCents: validated.totals.creditCents,
        signedCents: validated.totals.signedCents
      }
      /** @param {any} result @param {boolean} requireAmounts @param {() => void} clearStored */
      const finish = (result, requireAmounts, clearStored) => {
        if (result?.outcome === 'refused') { clearStored(); return result }
        if (result?.outcome !== 'committed_local') {
          throw new Error('The local bank import result is unresolved. Retry the same saved import before continuing.')
        }
        validateImportReceipt(result.result, expected, requireAmounts)
        clearStored()
        return result
      }
      const pointerKey = pointerKeyFor(digest)
      const pointer = readStoredRecord(storage, pointerKey)
      if (pointer && (pointer.version !== 2 || pointer.command !== BANK_IMPORT_COMMAND
        || pointer.digest !== digest || pointer.bank_account_id !== validated.bankAccountId
        || !UUID.test(String(pointer.operation_id || '')))) {
        throw new Error('A saved bank import pointer has different details. Retry the original reviewed statement before starting another change.')
      }
      const legacyKey = legacyKeyFor(validated.bankAccountId, intent.file_name)
      const legacy = readStoredRecord(storage, legacyKey)
      const open = await bridge.getOpenIntents()
      if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No bank change was submitted.')
      if (legacy) {
        if (legacy.command !== BANK_IMPORT_COMMAND || !isRecord(legacy.payload) || !UUID.test(String(legacy.operation_id || ''))) {
          throw new Error('Saved legacy bank recovery data is malformed. Stop and contact support before retrying; nothing was submitted.')
        }
        if (legacy.payload.bank_account_id === validated.bankAccountId) {
          // Recover the legacy operation verbatim once (its journal envelope
          // is authoritative), then expire the plaintext renderer payload.
          const legacyExpected = legacyImportExpected(legacy.payload)
          const pendingLegacy = open.find((item) => item.operation_id === legacy.operation_id)
          if (pendingLegacy && pendingLegacy.command !== BANK_IMPORT_COMMAND) {
            throw new Error('The saved legacy bank operation does not match this import. Contact support before continuing.')
          }
          if (!pendingLegacy && open.length) throw new Error('Resolve the existing local operation before starting another bank change.')
          const legacyResult = pendingLegacy
            ? await bridge.retryOperation(String(legacy.operation_id))
            : await bridge.command({ command: BANK_IMPORT_COMMAND, payload: legacy.payload, operation_id: String(legacy.operation_id) })
          const finishLegacy = (/** @type {any} */ result) => {
            if (result?.outcome === 'refused') {
              storage.removeItem(legacyKey)
              if (pointer) storage.removeItem(pointerKey)
              return result
            }
            if (result?.outcome !== 'committed_local') {
              throw new Error('The local bank import result is unresolved. Retry the same saved import before continuing.')
            }
            validateImportReceipt(result.result, legacyExpected, false)
            storage.removeItem(legacyKey)
            if (pointer) storage.removeItem(pointerKey)
            return result
          }
          return finishLegacy(legacyResult)
        }
        if (open.some((item) => item.operation_id === legacy.operation_id)) {
          throw new Error('Resolve the existing local operation before starting another bank change.')
        }
        storage.removeItem(legacyKey)
      }
      expireStaleLegacyPointers(storage, open)
      const pending = pointer ? open.find((item) => item.operation_id === pointer.operation_id) : null
      if (pending && pending.command !== BANK_IMPORT_COMMAND) {
        throw new Error('The saved local operation does not match this bank import. Contact support before retrying.')
      }
      if (!pending && open.length) throw new Error('Resolve the existing local operation before starting another bank change.')
      let operationId = pointer ? String(pointer.operation_id) : ''
      if (!pointer) {
        operationId = globalThis.crypto?.randomUUID?.() || ''
        if (!UUID.test(operationId)) throw new Error('A stable local operation ID could not be created. No bank change was submitted.')
        const nextPointer = {
          version: 2,
          command: BANK_IMPORT_COMMAND,
          operation_id: operationId,
          digest,
          bank_account_id: validated.bankAccountId
        }
        try { storage.setItem(pointerKey, JSON.stringify(nextPointer)) } catch {
          throw new Error('The bank import pointer could not be saved for safe retry. No change was submitted.')
        }
      }
      const result = pending
        ? await bridge.retryOperation(operationId)
        : await bridge.command({ command: BANK_IMPORT_COMMAND, payload, operation_id: operationId })
      return finish(result, true, () => storage.removeItem(pointerKey))
    },
    async submitApproved(command, payload, operationKey, pin) {
      if (!['accounting.bank.reconciliation.complete', 'accounting.bank.allocation.review'].includes(command)
        || !/^[a-z0-9][a-z0-9:_-]{0,180}$/i.test(String(operationKey || '')) || !isRecord(payload)) {
        throw new Error('The local bank approval operation is invalid and was not submitted.')
      }
      if (!bridge.requestApprovalForCommand || typeof bridge.getOpenIntents !== 'function' || typeof bridge.retryOperation !== 'function') {
        throw new Error('Local approval and recovery are unavailable. No bank change was submitted.')
      }
      const storage = globalThis.localStorage
      if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function') {
        throw new Error('Durable local retry storage is unavailable. No bank change was submitted.')
      }
      const key = `bar-local:bank-approval:${scope.business_id}:${scope.outlet_id}:${scope.actor_staff_id}:${operationKey}`
      let saved = null
      try { saved = JSON.parse(storage.getItem(key) || 'null') } catch {
        throw new Error('Saved bank approval recovery data could not be read. Stop before retrying this operation.')
      }
      if (saved && (saved.command !== command || JSON.stringify(saved.payload) !== JSON.stringify(payload)
        || !UUID.test(String(saved.operation_id || '')) || !UUID.test(String(saved.approval_id || '')))) {
        throw new Error('A saved bank approval has different details. Retry the original details before starting another change.')
      }
      const open = await bridge.getOpenIntents()
      if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No bank change was submitted.')
      const pending = saved && open.find((item) => item.operation_id === saved.operation_id)
      if (pending && pending.command !== command) throw new Error('The saved bank approval does not match this action. Contact support before retrying.')
      if (!pending && open.length) throw new Error('Resolve the existing local operation before starting another bank approval.')
      if (!saved) {
        if (!/^\d{4,12}$/.test(String(pin || ''))) throw new Error('Enter a different authorised manager PIN for this approval.')
        const operation_id = globalThis.crypto?.randomUUID?.()
        if (!UUID.test(String(operation_id || ''))) throw new Error('A stable local operation ID could not be created. No bank change was submitted.')
        const approval = await bridge.requestApprovalForCommand({ command, payload, pin: String(pin), operation_id })
        if (!UUID.test(String(approval?.approval_id || ''))) throw new Error('Manager approval was not confirmed. Nothing was submitted.')
        saved = { command, payload, operation_id, approval_id: approval.approval_id }
        try { storage.setItem(key, JSON.stringify(saved)) } catch {
          throw new Error('The bank approval could not be saved for safe recovery. No change was submitted.')
        }
      }
      const result = pending ? await bridge.retryOperation(saved.operation_id)
        : await bridge.command({ command, payload: { ...payload, approval_id: saved.approval_id }, operation_id: saved.operation_id })
      if (result?.outcome === 'committed_local' || result?.outcome === 'refused') storage.removeItem(key)
      if (!['committed_local', 'refused'].includes(result?.outcome)) throw new Error('The local bank approval result is unresolved. Retry the same saved action before continuing.')
      return result
    }
  }
}
