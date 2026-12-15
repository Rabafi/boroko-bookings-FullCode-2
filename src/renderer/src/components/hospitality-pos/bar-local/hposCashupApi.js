// @ts-check
import { loadCompleteBarList } from '../../../../../shared/barLocalPagination.js'

const nonEmpty = (value) => typeof value === 'string' && value.trim().length > 0
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const REPORT_ID = /^[a-f0-9]{32}$/
const SHA256 = /^[a-f0-9]{64}$/
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const SIGNED_MONEY = /^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/
const validSignedMoney = (value) => typeof value === 'string' && SIGNED_MONEY.test(value)
const LOCAL_PROOF_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png'])

function closeReportProofCoverageComplete(cashups) {
  return Array.isArray(cashups) && cashups.every((cashup) => isRecord(cashup)
    && UUID.test(String(cashup.cashup_id || ''))
    && Array.isArray(cashup.proof_attachments)
    && cashup.proof_attachments.every((proof) => isRecord(proof)
      && UUID.test(String(proof.attachment_id || ''))
      && UUID.test(String(proof.uploaded_by || ''))
      && UUID.test(String(proof.operation_id || ''))
      && typeof proof.file_name === 'string' && proof.file_name.length > 0 && proof.file_name.length <= 120
      && LOCAL_PROOF_TYPES.has(proof.mime_type)
      && Number.isSafeInteger(proof.byte_count) && proof.byte_count >= 1 && proof.byte_count <= 614400
      && SHA256.test(String(proof.sha256 || ''))
      && Number.isFinite(Date.parse(String(proof.created_at || '')))))
}

function closeReportCompEvidenceComplete(report) {
  const validLines = (lines) => Array.isArray(lines) && lines.every((line) => isRecord(line)
    && nonEmpty(line.account_code) && ['asset', 'liability', 'equity', 'revenue', 'expense'].includes(line.account_type)
    && validSignedMoney(line.debit) && validSignedMoney(line.credit)
    && Number(line.debit) >= 0 && Number(line.credit) >= 0
    && !(Number(line.debit) > 0 && Number(line.credit) > 0) && nonEmpty(line.description))
  const countLine = (lines, type, debit, credit, accountCode) => lines.filter((line) => line.account_type === type
    && Number(line.debit) === debit && Number(line.credit) === credit
    && (accountCode === undefined || line.account_code === accountCode)).length
  const sales = report?.sales
  if (!Array.isArray(sales) || !isRecord(report?.counts)) return false
  const compSales = sales.filter((sale) => isRecord(sale) && isRecord(sale.comp))
  const statuses = compSales.map((sale) => [sale.comp.stock_cost_posting?.status, sale.comp.sales_discount_posting?.status])
  const expectedCounts = {
    comps: compSales.length,
    comps_without_journal: statuses.filter(([stock, discount]) => stock === 'not_posted' && discount === 'not_posted').length,
    comps_without_cogs_journal: statuses.filter(([stock]) => stock !== 'posted').length,
    comps_without_sales_discount_journal: statuses.filter(([, discount]) => discount !== 'posted').length,
    comps_without_complete_journal: statuses.filter(([stock, discount]) => stock !== 'posted' || discount !== 'posted').length
  }
  if (Object.entries(expectedCounts).some(([key, expected]) => !Number.isSafeInteger(report.counts[key])
    || report.counts[key] !== expected)) return false
  return sales.every((sale) => {
    if (!isRecord(sale)) return false
    if (sale.comp == null) return true
    if (!isRecord(sale.comp)) return false
    const comp = sale.comp
    const stock = comp.stock_cost_posting
    const discount = comp.sales_discount_posting
    const validStatus = (value) => ['not_posted', 'posted', 'unavailable'].includes(String(value?.status || ''))
    if (!UUID.test(String(sale.sale_id || '')) || !UUID.test(String(comp.comp_id || ''))
      || !UUID.test(String(comp.sale_line_id || '')) || !UUID.test(String(comp.product_id || ''))
      || !UUID.test(String(comp.operation_id || '')) || !nonEmpty(comp.name) || !nonEmpty(comp.reason)
      || !validSignedMoney(comp.menu_value_discount) || Number(comp.menu_value_discount) <= 0
      || comp.tax_removed !== true || !UUID.test(String(comp.approved_by_staff_id || ''))
      || typeof comp.stock_cost_complete !== 'boolean'
      || !['frozen_stock_movements', 'frozen_recipe_snapshot', 'unavailable'].includes(String(comp.stock_cost_basis || ''))
      || (comp.stock_cost_complete && (!validSignedMoney(comp.stock_cost) || Number(comp.stock_cost) <= 0))
      || !isRecord(stock) || !validStatus(stock) || !nonEmpty(stock.reason)
      || !isRecord(discount) || !validStatus(discount) || !nonEmpty(discount.reason)
      || discount.treatment !== 'sales_discount_contra_revenue') return false
    if (stock.status === 'posted' && (!UUID.test(String(stock.journal_entry_id || ''))
      || !validSignedMoney(stock.amount) || stock.amount !== comp.stock_cost
      || !nonEmpty(stock.debit_account_code) || !nonEmpty(stock.credit_account_code)
      || !validLines(stock.journal_lines) || ![2, 4].includes(stock.journal_lines.length)
      || countLine(stock.journal_lines, 'expense', Number(comp.stock_cost), 0, stock.debit_account_code) !== 1
      || countLine(stock.journal_lines, 'asset', 0, Number(comp.stock_cost), stock.credit_account_code) !== 1)) return false
    if (discount.status === 'posted' && (!UUID.test(String(discount.journal_entry_id || ''))
      || discount.journal_entry_id !== stock.journal_entry_id
      || !validSignedMoney(discount.amount) || discount.amount !== comp.menu_value_discount
      || !nonEmpty(discount.discount_account_code) || !nonEmpty(discount.revenue_account_code)
      || discount.discount_account_code === discount.revenue_account_code
      || !validLines(discount.journal_lines) || discount.journal_lines.length !== 4
      || JSON.stringify(discount.journal_lines) !== JSON.stringify(stock.journal_lines)
      || countLine(discount.journal_lines, 'revenue', Number(comp.menu_value_discount), 0, discount.discount_account_code) !== 1
      || countLine(discount.journal_lines, 'revenue', 0, Number(comp.menu_value_discount), discount.revenue_account_code) !== 1)) return false
    return true
  })
}

function validateExternalApprovalEvidence(report, operatorCountedCard, operatorCountedMobileMoney, acknowledged) {
  const external = report?.external_settlement
  const approval = report?.report_approval?.status === 'manager_approved' ? report.report_approval : {}
  if (!isRecord(external) || external.provider_acknowledged !== null || external.evidence_only !== true) {
    throw new Error('External settlement evidence is unavailable or does not prove a provider acknowledgement. Refresh the exact local report before approving it.')
  }
  if (external.status === 'no_external_tenders') {
    if (external.external_tender_entry_count !== 0 || acknowledged === true
      || operatorCountedCard || operatorCountedMobileMoney) {
      throw new Error('This report has no external tender entries. Remove manual settlement counts and refresh before approving it.')
    }
    return
  }
  if (external.status !== 'unverified_external' || acknowledged !== true) {
    throw new Error('Acknowledge that card and mobile-money totals are manual comparisons, not provider-confirmed settlement.')
  }
  const mobileCount = external.mobile_money_tender_entry_count
  const totalCount = external.external_tender_entry_count
  const cardCountFieldPresent = external.card_tender_entry_count !== null && external.card_tender_entry_count !== undefined
  const cardCount = Number.isSafeInteger(external.card_tender_entry_count)
    ? external.card_tender_entry_count
    : Number.isSafeInteger(totalCount) && Number.isSafeInteger(mobileCount) ? totalCount - mobileCount : null
  if (!Number.isSafeInteger(totalCount) || totalCount < 1 || !Number.isSafeInteger(mobileCount) || mobileCount < 0
      || (cardCountFieldPresent && (!Number.isSafeInteger(external.card_tender_entry_count) || external.card_tender_entry_count < 0))
      || !Number.isSafeInteger(cardCount) || cardCount < 0
      || (Number.isSafeInteger(totalCount) && cardCount + mobileCount !== totalCount)) {
    throw new Error('The report’s card and mobile-money entry counts are incomplete. Refresh the local report before approving it.')
  }
  const checks = [
    { kind: 'card', count: cardCount, value: operatorCountedCard, saved: approval.operator_counted_card, expected: external.expected_card },
    { kind: 'mobile-money', count: mobileCount, value: operatorCountedMobileMoney, saved: approval.operator_counted_mobile_money, expected: external.expected_mobile_money }
  ]
  for (const check of checks) {
    const raw = check.value == null || check.value === '' ? (check.saved == null ? '' : String(check.saved)) : String(check.value)
    if (check.saved != null && raw !== String(check.saved)) {
      throw new Error(`The previously approved ${check.kind} statement count is immutable. Refresh the report and retain its saved value.`)
    }
    if (check.count > 0 && !validSignedMoney(raw)) {
      throw new Error(`Enter a valid signed ${check.kind} statement net amount with up to two decimal places before approving this report.`)
    }
    const expected = typeof check.expected === 'number' && Number.isFinite(check.expected)
      ? String(check.expected) : check.expected
    if (check.count > 0 && !validSignedMoney(expected)) {
      throw new Error(`The report’s expected ${check.kind} net amount is missing or malformed. Refresh the local report before approving it.`)
    }
    if (check.count === 0 && raw !== '') {
      throw new Error(`This report contains no ${check.kind} tender entries; remove that manual count before approving it.`)
    }
  }
}

function validExistingApproval(report) {
  const approval = report?.report_approval
  return isRecord(approval) && approval.status === 'manager_approved'
    && approval.cryptographic_signature === false
    && approval.business_id === report.business_id && approval.outlet_id === report.outlet_id
    && approval.business_date === report.business_date && approval.report_id === report.report_id
    && approval.content_sha256 === report.content_sha256
    && Number.isSafeInteger(approval.snapshot_watermark) && approval.snapshot_watermark >= 0
    && Number.isSafeInteger(approval.commit_sequence) && approval.snapshot_watermark < approval.commit_sequence
    && approval.commit_sequence === report.snapshot_watermark
    && UUID.test(String(approval.actor_staff_id || ''))
    && UUID.test(String(approval.approved_by_staff_id || ''))
    && approval.actor_staff_id !== approval.approved_by_staff_id
    && UUID.test(String(approval.approval_id || ''))
    && UUID.test(String(approval.operation_id || ''))
    && (approval.supersedes_approval_id === null || approval.supersedes_approval_id === undefined
      || (UUID.test(String(approval.supersedes_approval_id))
        && approval.supersedes_approval_id !== approval.approval_id))
    && Number.isFinite(Date.parse(String(approval.approved_at || '')))
}

function closeReportScopeMatches(response, trustedScope) {
  const scope = response?.scope
  return isRecord(scope)
    && scope.business_id === trustedScope.business_id
    && scope.authority_id === trustedScope.authority_id
    && scope.authority_epoch === trustedScope.authority_epoch
    && scope.outlet_id === trustedScope.outlet_id
    && scope.actor_staff_id === trustedScope.actor_staff_id
    && scope.device_id === trustedScope.device_id
    && scope.role === trustedScope.role
}
const closeReportOperationScopeMatches = (scope, trustedScope) => isRecord(scope)
  && scope.business_id === trustedScope.business_id
  && scope.authority_id === trustedScope.authority_id
  && scope.authority_epoch === trustedScope.authority_epoch
  && scope.outlet_id === trustedScope.outlet_id
  && scope.actor_staff_id === trustedScope.actor_staff_id
  && scope.device_id === trustedScope.device_id
const CLOSE_APPROVAL_FIELDS = ['outlet_id', 'business_date', 'report_id', 'snapshot_watermark', 'content_sha256']
const closeApprovalPayloadMatches = (payload, report) => isRecord(payload)
  && CLOSE_APPROVAL_FIELDS.every((field) => payload[field] === report[field])

/** Exact one-day snapshot and approval path for the original Cash & Close
 * page. The business/outlet/operator/device scope comes from the signed local
 * bootstrap response, then every report read is checked against it. @param {any} bridge */
export function createLocalHposCloseReportApi(bridge) {
  if (!bridge || typeof bridge.query !== 'function' || typeof bridge.command !== 'function'
    || typeof bridge.requestApprovalForCommand !== 'function' || typeof bridge.getOpenIntents !== 'function'
    || typeof bridge.retryOperation !== 'function' || typeof bridge.getOperation !== 'function') {
    throw new TypeError('The local close-report bridge is incomplete.')
  }
  const attempted = new Set()
  const bootstrapScope = async () => {
    const bootstrap = await bridge.query('bootstrap', {})
    const scope = bootstrap?.scope
    if (bootstrap?.complete !== true || bootstrap?.pagination?.has_more !== false
      || !isRecord(scope) || !['business_id', 'authority_id', 'outlet_id', 'actor_staff_id', 'device_id', 'role']
        .every((key) => nonEmpty(scope[key])) || !Number.isSafeInteger(scope.authority_epoch) || scope.authority_epoch < 1) {
      throw new Error('The signed-in Bar scope could not be verified. Refresh the local session before reviewing this report.')
    }
    return scope
  }
  const committed = (result, operationId) => {
    if (result?.outcome !== 'committed_local') {
      const error = result?.error || {}
      throw Object.assign(new Error(error.message || error.safe_message || 'The local service did not confirm this exact close-report approval. Retry the saved operation or refresh the report.'), {
        outcome: result?.outcome || 'unknown', code: error.code, operationId
      })
    }
    return result
  }
  return {
    async read(businessDate) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(businessDate || ''))) throw new Error('Choose one valid business date for the close report.')
      const trustedScope = await bootstrapScope()
      const result = await bridge.query('reports.cashup', {
        outlet_id: trustedScope.outlet_id, from: businessDate, to: businessDate
      })
      if (result?.complete !== true || result?.pagination?.has_more !== false
        || !Array.isArray(result?.unavailable) || result.unavailable.length !== 0
        || !closeReportScopeMatches(result, trustedScope)) {
        throw new Error('The close report is unavailable or incomplete for the current signed-in Bar scope. Refresh after checking the local service.')
      }
      const report = result?.data?.close_of_night
      if (!isRecord(report) || report.projection_complete !== true
        || report.business_id !== trustedScope.business_id || report.outlet_id !== trustedScope.outlet_id
        || report.business_date !== businessDate || !REPORT_ID.test(String(report.report_id || ''))
        || !Number.isSafeInteger(report.snapshot_watermark) || report.snapshot_watermark < 0
        || !SHA256.test(String(report.content_sha256 || ''))
        || !isRecord(report.totals) || !isRecord(report.counts)
        || !Array.isArray(report.sales) || !Array.isArray(report.tenders)
        || !Array.isArray(report.cashups) || !Array.isArray(report.drawer_periods)
        || !Array.isArray(report.cash_movements) || !Array.isArray(report.currently_open_tabs)
        || !Array.isArray(report.manager_review_gaps) || !isRecord(report.external_settlement)
        || !['no_external_tenders', 'unverified_external'].includes(String(report.external_settlement.status || ''))
        || !isRecord(report.report_approval) || !SHA256.test(String(report.report_approval.content_sha256 || ''))
        || !['unsigned', 'manager_approved', 'stale'].includes(String(report.report_approval.status || ''))
        || !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark !== report.snapshot_watermark) {
        throw new Error('The local service did not return a complete, identity-matched close-report snapshot. No empty or approved state is assumed.')
      }
      if (!closeReportCompEvidenceComplete(report)) {
        throw new Error('The local close report is missing exact comp reason, approver, Sales Discounts or frozen-cost journal evidence. Refresh after updating the local Bar service; approval and export remain unavailable until the comp snapshot is complete.')
      }
      if (!closeReportProofCoverageComplete(report.cashups)) {
        throw new Error('The local service did not bind every cash-up proof list to this report snapshot. Refresh after the local Bar service is updated; approval and export remain unavailable until evidence coverage is complete.')
      }
      if (report.external_settlement.evidence_only !== true || report.external_settlement.provider_acknowledged !== null
        || (report.external_settlement.status === 'no_external_tenders' && report.external_settlement.external_tender_entry_count !== 0)
        || (report.external_settlement.status === 'unverified_external'
          && (!Number.isSafeInteger(report.external_settlement.external_tender_entry_count)
            || report.external_settlement.external_tender_entry_count < 1
            || !Number.isSafeInteger(report.external_settlement.mobile_money_tender_entry_count)
            || report.external_settlement.mobile_money_tender_entry_count < 0
            || (report.external_settlement.card_tender_entry_count !== null
              && report.external_settlement.card_tender_entry_count !== undefined
              && (!Number.isSafeInteger(report.external_settlement.card_tender_entry_count)
                || report.external_settlement.card_tender_entry_count < 0))
            || (Number.isSafeInteger(report.external_settlement.card_tender_entry_count)
              && report.external_settlement.card_tender_entry_count + report.external_settlement.mobile_money_tender_entry_count
                !== report.external_settlement.external_tender_entry_count)))) {
        throw new Error('External settlement evidence is incomplete or inconsistent. Refresh before approving or exporting this report.')
      }
      const approval = report.report_approval
      if (report.external_settlement.status === 'no_external_tenders' && approval.status === 'manager_approved'
        && (approval.external_settlement_acknowledged !== false
          || [approval.operator_counted_card, approval.operator_counted_mobile_money,
            approval.expected_card_at_count, approval.expected_mobile_money_at_count,
            approval.card_difference, approval.mobile_money_difference]
            .some((value) => value !== null && value !== undefined))) {
        throw new Error('The saved approval contains manual settlement evidence despite having no external tenders. Preserve it and refresh the local service before relying on this report.')
      }
      if (report.report_approval.status === 'manager_approved' && !validExistingApproval(report)) {
        throw new Error('The saved manager approval identity does not match this exact snapshot. Preserve the operation journal and refresh the local service before exporting or completing evidence.')
      }
      return { report, scope: trustedScope }
    },
    async openApprovals() {
      const trustedScope = await bootstrapScope()
      const rows = await bridge.getOpenIntents()
      if (!Array.isArray(rows)) throw new Error('Saved close-report approvals could not be checked. Preserve the local operation journal and refresh before continuing.')
      const operations = rows.filter((row) => row?.command === 'reports.close.approve')
      if (operations.some((row) => !nonEmpty(row.operation_id) || !closeReportOperationScopeMatches(row.scope, trustedScope)
        || !isRecord(row.payload)
        || row.payload.outlet_id !== trustedScope.outlet_id
        || !/^\d{4}-\d{2}-\d{2}$/.test(String(row.payload.business_date || ''))
        || !REPORT_ID.test(String(row.payload.report_id || ''))
        || !Number.isSafeInteger(row.payload.snapshot_watermark)
        || !SHA256.test(String(row.payload.content_sha256 || '')))) {
        throw new Error('A saved close-report approval is incomplete or belongs to a different outlet. Preserve the operation journal and return to its original outlet before retrying.')
      }
      return { scope: trustedScope, operations }
    },
    async recover(operationId, { expectedScope } = {}) {
      if (!nonEmpty(operationId) || !isRecord(expectedScope)) throw new Error('Refresh the active local Bar scope before retrying its saved approval.')
      const trustedScope = await bootstrapScope()
      if (!closeReportScopeMatches({ scope: trustedScope }, expectedScope)) {
        throw new Error('The active Bar, outlet, operator or authority changed. Return to the original scope before retrying the saved approval.')
      }
      const rows = await bridge.getOpenIntents()
      if (!Array.isArray(rows)) throw new Error('Saved local operations could not be checked. Preserve the journal and refresh before retrying.')
      const row = rows.find((item) => item?.operation_id === operationId)
      if (!row) throw new Error('That approval is no longer unresolved. Refresh the report and operation journal before retrying.')
      if (row.command !== 'reports.close.approve' || !closeReportOperationScopeMatches(row.scope, trustedScope)
        || !isRecord(row.payload)
        || row.payload.outlet_id !== trustedScope.outlet_id
        || !/^\d{4}-\d{2}-\d{2}$/.test(String(row.payload.business_date || ''))
        || !REPORT_ID.test(String(row.payload.report_id || ''))
        || !Number.isSafeInteger(row.payload.snapshot_watermark)
        || !SHA256.test(String(row.payload.content_sha256 || ''))) {
        throw new Error('The saved approval is incomplete or belongs to another outlet. Preserve it and return to its original local scope.')
      }
      return committed(await bridge.retryOperation(operationId), operationId)
    },
    async approve({ report, expectedScope, businessDate, pin, note, operatorCountedCard, operatorCountedMobileMoney, acknowledgeExternalUnverified, operationId }) {
      if (!isRecord(report) || !REPORT_ID.test(String(report.report_id || '')) || !SHA256.test(String(report.content_sha256 || ''))
        || !Number.isSafeInteger(report.snapshot_watermark) || !nonEmpty(operationId) || !UUID.test(String(operationId))
        || !/^\d{4}-\d{2}-\d{2}$/.test(String(businessDate || '')) || report.business_date !== businessDate
        || report.projection_complete !== true || report.report_state !== 'manager_reviews_complete'
        || !Array.isArray(report.manager_review_gaps) || report.manager_review_gaps.length > 0
        || !isRecord(expectedScope)) {
        throw new Error('Refresh the complete saved report before requesting its independent approval.')
      }
      const trustedScope = await bootstrapScope()
      if (!closeReportScopeMatches({ scope: trustedScope }, expectedScope)
        || report.business_id !== trustedScope.business_id || report.outlet_id !== trustedScope.outlet_id) {
        throw new Error('The active Bar, outlet, operator or authority changed. Refresh the close report before approving it.')
      }
      if (report.report_approval?.status === 'manager_approved' && !validExistingApproval(report)) {
        throw new Error('The saved manager approval identity does not match this exact report snapshot. Refresh the local report and approval journal before continuing.')
      }
      const externalAcknowledged = acknowledgeExternalUnverified === true
        || report.report_approval?.status === 'manager_approved'
          && report.report_approval.external_settlement_acknowledged === true
      const effectiveCardCount = operatorCountedCard === null || operatorCountedCard === undefined || operatorCountedCard === ''
        ? report.report_approval?.status === 'manager_approved' ? report.report_approval.operator_counted_card : operatorCountedCard
        : operatorCountedCard
      const effectiveMobileMoneyCount = operatorCountedMobileMoney === null || operatorCountedMobileMoney === undefined || operatorCountedMobileMoney === ''
        ? report.report_approval?.status === 'manager_approved' ? report.report_approval.operator_counted_mobile_money : operatorCountedMobileMoney
        : operatorCountedMobileMoney
      validateExternalApprovalEvidence(report, effectiveCardCount, effectiveMobileMoneyCount,
        externalAcknowledged)
      if (String(note || '').trim().length > 500) throw new Error('Keep the manager approval note within 500 characters.')
      const existing = await bridge.getOpenIntents()
      if (!Array.isArray(existing)) throw new Error('Saved local operations could not be checked. Restore the operation journal before starting an approval.')
      const prior = existing.find((row) => row?.operation_id === operationId)
      if (prior && (prior.command !== 'reports.close.approve'
        || !closeReportOperationScopeMatches(prior.scope, trustedScope)
        || !closeApprovalPayloadMatches(prior.payload, report))) {
        throw new Error('The saved operation ID belongs to a different local action or report snapshot. Preserve it and refresh the operation journal.')
      }
      if (attempted.has(operationId) || prior) {
        return committed(await bridge.retryOperation(operationId), operationId)
      }
      // A committed command may no longer appear in the unresolved-intent
      // list after its reply was lost. Resolve that exact ID before requesting
      // another manager PIN or creating another approval envelope.
      let savedStatus
      try {
        savedStatus = await bridge.getOperation(operationId)
      } catch (statusError) {
        if (statusError?.code !== 'OPERATION_NOT_FOUND') throw statusError
      }
      if (savedStatus) {
        if (savedStatus.operation_id !== operationId) {
          throw new Error('The local service returned status for a different close-report operation. Preserve the saved ID and refresh before continuing.')
        }
        if (savedStatus.status === 'committed') {
          const { report: verifiedReport, scope: verifiedScope } = await this.read(businessDate)
          const committedApproval = savedStatus.result
          const committedResultMatches = isRecord(committedApproval)
            && committedApproval.operation_id === operationId
            && committedApproval.report_id === report.report_id
            && committedApproval.business_id === report.business_id
            && committedApproval.outlet_id === report.outlet_id
            && committedApproval.business_date === businessDate
            && committedApproval.snapshot_watermark === report.snapshot_watermark
            && committedApproval.content_sha256 === report.content_sha256
          const currentApprovalMatches = verifiedReport.report_approval?.operation_id === operationId
            || (committedResultMatches
              && verifiedReport.report_approval?.supersedes_approval_id === committedApproval.approval_id)
          if (!closeReportScopeMatches({ scope: verifiedScope }, expectedScope)
            || verifiedReport.report_id !== report.report_id
            || verifiedReport.business_date !== report.business_date
            || verifiedReport.snapshot_watermark !== report.snapshot_watermark
            || verifiedReport.content_sha256 !== report.content_sha256
            || !committedResultMatches || !currentApprovalMatches) {
            throw new Error('The saved operation is committed, but the current report does not prove it approved this exact snapshot. Preserve the operation and refresh before starting anything else.')
          }
          return committed({ outcome: 'committed_local', result: savedStatus.result, receipt: savedStatus.receipt }, operationId)
        }
        if (savedStatus.status === 'refused') {
          throw Object.assign(new Error(savedStatus.error?.message || 'The local authority refused this exact close-report approval.'), {
            outcome: 'refused', operationId
          })
        }
        if (savedStatus.status === 'executing') {
          return committed(await bridge.retryOperation(operationId), operationId)
        }
        throw new Error('The local service returned an unknown status for this saved close-report operation. Preserve its ID and refresh before continuing.')
      }
      if (existing.length) throw new Error('Resolve the earlier saved local operation before approving this close report.')
      if (!/^\d{4,12}$/.test(String(pin || ''))) throw new Error('Enter a different authorized manager’s PIN to approve the report.')
      const basePayload = {
        outlet_id: report.outlet_id,
        business_date: report.business_date,
        report_id: report.report_id,
        snapshot_watermark: report.snapshot_watermark,
        content_sha256: report.content_sha256,
        acknowledge_external_unverified: externalAcknowledged,
        ...(String(note || '').trim() ? { note: String(note).trim() } : {}),
        ...(effectiveCardCount !== '' && effectiveCardCount !== null && effectiveCardCount !== undefined ? { operator_counted_card: String(effectiveCardCount) } : {}),
        ...(effectiveMobileMoneyCount !== '' && effectiveMobileMoneyCount !== null && effectiveMobileMoneyCount !== undefined ? { operator_counted_mobile_money: String(effectiveMobileMoneyCount) } : {})
      }
      let approval
      try {
        approval = await bridge.requestApprovalForCommand({
          command: 'reports.close.approve', payload: basePayload, pin: String(pin), operation_id: operationId
        })
        if (!UUID.test(String(approval?.approval_id || ''))) throw new Error('Independent manager approval was not confirmed. No report approval was submitted.')
      } catch (cause) {
        throw Object.assign(new Error(cause?.message || 'The manager PIN could not authorize this report. No approval was submitted.'), {
          outcome: 'not_sent', operationId
        })
      }
      attempted.add(operationId)
      let result
      try {
        result = await bridge.command({
          command: 'reports.close.approve',
          operation_id: operationId,
          payload: { ...basePayload, approval_id: approval.approval_id }
        })
      } catch (cause) {
        const saved = await bridge.getOpenIntents()
        if (Array.isArray(saved) && !saved.some((row) => row?.operation_id === operationId)) {
          attempted.delete(operationId)
          throw Object.assign(new Error(cause?.message || 'The report approval was not dispatched. The displayed snapshot remains unchanged.'), {
            outcome: 'not_sent', operationId
          })
        }
        throw cause
      }
      return committed(result, operationId)
    }
  }
}

/**
 * Local adapter for the established Cash & Close page. Review approval and
 * the decision are bound to one stable operation and committed atomically by
 * the local authority.
 * @param {any} bridge
 * @param {{businessId?: string|null, outletId?: string|null, actorStaffId?: string|null, deviceId?: string|null, outletName?: string|null}} [scope]
 */
export function createLocalHposCashupApi(bridge, scope = {}) {
  if (!bridge || typeof bridge.query !== 'function' || typeof bridge.command !== 'function' || typeof bridge.requestApprovalForCommand !== 'function'
    || typeof bridge.getOpenIntents !== 'function' || typeof bridge.retryOperation !== 'function') {
    throw new TypeError('The local Bar cash-up bridge is incomplete.')
  }
  const businessId = typeof scope.businessId === 'string' ? scope.businessId : ''
  const outletId = typeof scope.outletId === 'string' ? scope.outletId : null
  const actorStaffId = typeof scope.actorStaffId === 'string' ? scope.actorStaffId : ''
  const deviceId = typeof scope.deviceId === 'string' ? scope.deviceId : ''
  const role = typeof scope.role === 'string' ? scope.role : ''
  const attempted = new Set()
  const verifyCurrentScope = async () => {
    if (!businessId || !outletId || !actorStaffId || !deviceId || !['owner', 'manager'].includes(role)) {
      throw new Error('The current Bar manager, outlet or till scope is incomplete. Refresh the signed-in local session before continuing.')
    }
    const response = await bridge.query('bootstrap', {})
    const current = response?.scope
    if (response?.complete !== true || response?.pagination?.has_more !== false || !isRecord(current)
      || current.business_id !== businessId || current.outlet_id !== outletId || current.actor_staff_id !== actorStaffId
      || current.device_id !== deviceId || current.role !== role) {
      throw new Error('The active local Bar, outlet, operator, role or till changed. Refresh before reviewing or retrying cash-ups.')
    }
    return current
  }
  const confirmed = (result, operationId) => {
    if (result?.outcome !== 'committed_local') {
      const message = result?.error?.message || result?.error?.safe_message || 'The local Bar service did not confirm the cash-up review. Retry the saved review before starting another decision.'
      throw Object.assign(new Error(message), { outcome: result?.outcome || 'unknown', operationId })
    }
    return result
  }
  return {
    async listRecovery() {
      await verifyCurrentScope()
      const records = await bridge.getOpenIntents()
      if (!Array.isArray(records)) throw new Error('Saved local reviews could not be checked. Restore the operation journal before reviewing cash-ups.')
      return records.filter((record) => record.command === 'cashup.review').map((record) => {
        if (!nonEmpty(record.operation_id) || !isRecord(record.payload) || !nonEmpty(record.payload.cashup_id)
          || !['approved', 'rejected'].includes(String(record.payload.decision || ''))) {
          throw new Error('A saved cash-up review is incomplete. Preserve the operation journal and contact the owner before retrying.')
        }
        return record
      })
    },
    async recover(operationId) {
      await verifyCurrentScope()
      const records = await bridge.getOpenIntents()
      if (!Array.isArray(records)) throw new Error('Saved local operations could not be checked. Preserve the journal before retrying a cash-up decision.')
      const record = records.find((item) => item?.operation_id === operationId)
      if (!record || record.command !== 'cashup.review' || !isRecord(record.payload)
        || !nonEmpty(record.payload.cashup_id) || !['approved', 'rejected'].includes(String(record.payload.decision || ''))) {
        throw new Error('The selected local operation is not a verifiable unresolved cash-up review. Refresh the queue and preserve the saved operation.')
      }
      return confirmed(await bridge.retryOperation(operationId), operationId)
    },
    async listPending() {
      if (!businessId || !outletId || !actorStaffId) throw new Error('The local business, manager and outlet scope is unavailable. Refresh before reviewing cash-ups.')
      const rows = await loadCompleteBarList(async (name, filters) => {
        const result = await bridge.query(name, filters)
        const responseScope = result?.scope
        if (!isRecord(responseScope) || responseScope.business_id !== businessId || responseScope.outlet_id !== outletId
          || responseScope.actor_staff_id !== actorStaffId || !['owner', 'manager'].includes(String(responseScope.role || ''))
          || (deviceId && responseScope.device_id !== deviceId)) {
          throw new Error('The local cash-up queue belongs to a different business, outlet, manager or device. Refresh the signed-in session before reviewing it.')
        }
        return result
      }, 'cashup.pending', { outlet_id: outletId })
      return rows.map((row) => {
        if (!row || !nonEmpty(row.cashup_id) || !nonEmpty(row.shift_id) || !nonEmpty(row.staff_id)
          || !nonEmpty(row.counted_cash) || !nonEmpty(row.expected_cash) || row.status !== 'submitted') {
          throw new Error('The local Bar service returned an incomplete submitted cash-up. Refresh before reviewing it.')
        }
        return {
          id: row.cashup_id,
          shift_id: row.shift_id,
          staff_id: row.staff_id,
          cashier_name: row.cashier_name || 'Till operator',
          outlet_id: outletId,
          outlet_name: scope.outletName || 'Service outlet',
          submitted_at: row.submitted_at,
          expected_cash_drawer: row.expected_cash,
          counted_by_method: { cash: row.counted_cash, card: row.counted_card ?? null },
          notes: row.notes || null,
          status: row.status,
          business_date: row.business_date,
          proof_refs: Array.isArray(row.proof_refs) ? row.proof_refs : []
        }
      })
    },
    async review({ cashupId, decision, reason, pin, operationId }) {
      await verifyCurrentScope()
      if (!outletId) throw new Error('The local outlet scope is unavailable. Refresh before reviewing cash-ups.')
      if (!nonEmpty(cashupId) || !['approved', 'rejected'].includes(decision) || !nonEmpty(operationId)) {
        throw new Error('The cash-up decision is incomplete. Refresh and try again.')
      }
      if (decision === 'rejected' && !nonEmpty(reason)) throw new Error('Enter a correction note before returning this cash-up.')
      // A second approval would change approval_id in the durable payload.
      // Recover the exact saved envelope once dispatch has been attempted.
      if (attempted.has(operationId)) return confirmed(await bridge.retryOperation(operationId), operationId)
      const open = await bridge.getOpenIntents()
      if (!Array.isArray(open)) throw new Error('Saved local operations could not be checked. Restore the operation journal before reviewing cash-ups.')
      const saved = open.find((record) => record.operation_id === operationId)
      if (saved) {
        if (saved.command !== 'cashup.review' || !isRecord(saved.payload)
          || saved.payload.cashup_id !== cashupId || saved.payload.decision !== decision
          || (saved.payload.reason || null) !== (String(reason || '').trim() || null)) {
          throw new Error('The saved review operation has different cash-up details. Preserve it and retry only its original saved decision.')
        }
        return confirmed(await bridge.retryOperation(operationId), operationId)
      }
      if (open.length) throw new Error('Resolve the earlier saved local operation before starting another cash-up decision.')
      if (!/^\d{4,12}$/.test(String(pin || ''))) throw new Error('Enter the reviewing manager PIN.')
      const payload = { cashup_id: cashupId, decision, reason: String(reason || '').trim() || null }
      let approval
      try {
        approval = await bridge.requestApprovalForCommand({
          command: 'cashup.review', payload, pin: String(pin), operation_id: operationId
        })
        if (!nonEmpty(approval?.approval_id)) throw new Error('Manager approval was not confirmed. Nothing was submitted.')
      } catch (cause) {
        throw Object.assign(new Error(cause?.message || 'Manager approval could not be checked. Nothing was submitted.'), { outcome: 'not_sent', operationId })
      }
      attempted.add(operationId)
      let result
      try {
        result = await bridge.command({
          command: 'cashup.review', payload: { ...payload, approval_id: approval.approval_id }, operation_id: operationId
        })
      } catch (cause) {
        const records = await bridge.getOpenIntents()
        if (Array.isArray(records) && !records.some((record) => record.operation_id === operationId)) {
          attempted.delete(operationId)
          throw Object.assign(new Error(cause?.message || 'The local cash-up review was not dispatched.'), { outcome: 'not_sent', operationId })
        }
        throw cause
      }
      return confirmed(result, operationId)
    }
  }
}

/** Blind-count adapter for the existing My Cash-up page. */
export function createLocalHposMyCashupApi(bridge, scope) {
  const committed = (result, operationId) => {
    if (result?.outcome !== 'committed_local') {
      throw Object.assign(new Error(result?.error?.message || 'The cash-up handover is not confirmed. Recover its saved operation before submitting again.'), {
        outcome: result?.outcome || 'unknown', operationId
      })
    }
    return result
  }
  return {
    async openOperations() {
      const records = await bridge.getOpenIntents()
      if (!Array.isArray(records)) throw new Error('Saved local operations could not be checked. Restore the operation journal before submitting your count.')
      return records
    },
    async listReturned() {
      if (!scope.outletId || !scope.staffId) throw new Error('Your local staff or outlet scope is unavailable. Sign in again before counting.')
      const rows = await loadCompleteBarList(async (name, filters) => {
        const result = await bridge.query(name, filters)
        if (result?.scope?.outlet_id !== scope.outletId || result?.scope?.actor_staff_id !== scope.staffId) {
          throw new Error('Returned cash-ups belong to a different staff session or outlet. Sign in again before continuing.')
        }
        return result
      }, 'cashup.returned_mine', { outlet_id: scope.outletId })
      const ids = new Set()
      return rows.map((row) => {
        if (!nonEmpty(row.shift_id) || !nonEmpty(row.business_date) || ids.has(row.shift_id)) {
          throw new Error('The returned cash-up list is incomplete or duplicated. Refresh before counting.')
        }
        ids.add(row.shift_id)
        return { shift_id: row.shift_id, business_date: row.business_date, review_notes: row.review_notes || '' }
      })
    },
    async readMine(shiftId = null) {
      if (!scope.outletId || !scope.staffId) throw new Error('Your local staff or outlet scope is unavailable. Sign in again before counting.')
      const result = await bridge.query('cashup.mine', { outlet_id: scope.outletId, ...(shiftId ? { shift_id: shiftId } : {}) })
      if (result?.complete !== true || !result.data || typeof result.data !== 'object'
        || result.pagination?.has_more !== false || result.scope?.outlet_id !== scope.outletId
        || result.scope?.actor_staff_id !== scope.staffId) {
        throw new Error('Your local cash-up state is incomplete or belongs to a different session. Refresh before submitting a count.')
      }
      const { shift, submission } = result.data
      if ((shiftId && shift?.id !== shiftId) || (shift && (shift.staff_id !== scope.staffId || !Number.isSafeInteger(shift.version) || shift.version < 1))) {
        throw new Error('Your local shift identity or version is invalid. Refresh before counting.')
      }
      return { shift: shift || null, submission: submission || null }
    },
    async submit({ shiftId, shiftVersion, countedCash, notes, operationId }) {
      const open = await this.openOperations()
      if (open.some((record) => record.operation_id === operationId)) return this.recover(operationId)
      if (open.length) throw new Error('Resolve the earlier saved local operation before submitting another cash-up.')
      if (!/^[0-9]{1,12}(\.[0-9]{1,2})?$/.test(String(countedCash))) throw new Error('Enter a non-negative physical cash count with up to two decimal places.')
      return committed(await bridge.command({ command: 'cashup.handover', operation_id: operationId, payload: {
        shift_id: shiftId, expected_shift_version: shiftVersion, counted_cash: String(countedCash), notes: String(notes || '').trim() || null
      } }), operationId)
    },
    async recover(operationId) {
      return committed(await bridge.retryOperation(operationId), operationId)
    }
  }
}
