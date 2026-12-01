// @ts-check
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, Download, RefreshCw, ShieldCheck, WalletCards, XCircle } from 'lucide-react'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { canAccessCapability } from '../../../../shared/accessControl'
import { HposButton, HposNotice, HposPageHero } from './HposUi'
import HposCashupProofs from './HposCashupProofs'
import HposDrawerClose from './HposDrawerClose'
import { cashupApprovalAllowed, formatRecordedMoney, getCashupEvidence } from './hposCashupState'
import { createLocalHposCashupApi } from './bar-local/hposCashupApi.js'
import { createLocalHposDrawerApi } from './bar-local/hposDrawerApi.js'
import { loadCompleteBarList } from '../../../../shared/barLocalPagination.js'

/** @typedef {{id: string, shift_id?: string, status?: string, cashier_name?: string|null, outlet_name?: string|null, submitted_at?: string|null, notes?: string|null, expected_cash_drawer?: unknown, counted_by_method?: {cash?: unknown}|null, cash_tips_retained?: unknown}} HposCashupReviewExpectedView */
/** @typedef {{success?: boolean, error?: string, submissions?: HposCashupReviewExpectedView[], offline?: boolean, complete?: boolean}} HposCashupReviewListExpectedView */
/** @typedef {{submission: HposCashupReviewExpectedView, decision: 'approve'|'reject', operationId: string}} HposCashupReviewDraft */
/** @typedef {{operation_id: string, command?: string}} HposCashupRecoveryExpectedView */
/** @typedef {{id: string|null, name?: string|null, cash_model?: string|null}} HposCashupOutletExpectedView */
/** @typedef {{outletId: string, outletName: string, status: string}} HposCashupOlderDrawerExpectedView */
/** Fields below are only an expected renderer view. The loader's guards validate the named money/identity leaves; all other consumed leaves remain unknown. */
/** @typedef {{status: 'unsigned'|'manager_approved'|'stale', report_id: string, business_id: string, outlet_id: string, business_date: string, snapshot_watermark: number, content_sha256: string, cryptographic_signature: false, operator_count_basis: string, actor_staff_id?: unknown, external_settlement_acknowledged?: unknown, commit_sequence?: unknown, approval_id?: unknown, approved_by_staff_id?: unknown, operation_id?: unknown, approved_at?: unknown, mobile_money_count_evidence_status?: unknown, expected_mobile_money_at_count?: unknown, operator_counted_mobile_money?: unknown, mobile_money_difference?: unknown, card_count_evidence_status?: unknown, expected_card_at_count?: unknown, operator_counted_card?: unknown, card_difference?: unknown, card_provider_acknowledged?: null}} HposCloseReportApprovalExpectedView */
/** @typedef {{journal_entry_id: string, source_type: string, entry_date: string, operation_id: string}} HposCloseReportJournalExpectedView */
/** @typedef {{tender_id: string, method: string, amount: string, operation_id: string, drawer_period_id: string|null}} HposCloseReportSaleTenderExpectedView */
/** @typedef {{journal_entry_id: string, source_type: 'pos.comp_cost', entry_date: string, operation_id: string, amount: string, debit_account_code: string, credit_account_code: string}} HposCloseReportCompCostJournalExpectedView */
/** @typedef {{comp_id: string, sale_line_id: string, product_id: string, operation_id: string, name: string, quantity: string, reason: string, menu_value_discount: string, tax_removed: true, tax_config_version: number, created_at: string, approved_by_staff_id: string, approved_by_name: string, stock_cost: string|null, stock_cost_complete: boolean, stock_cost_basis: 'frozen_stock_movements'|'frozen_recipe_snapshot'|'unavailable', stock_movements: Array<{stock_movement_id: string, product_id: string, quantity_delta: string, reason: string, unit_cost: string|null, lot_events: Array<{lot_id: string, event_kind: string, quantity_delta: string, linked_lot_id: string|null}>}>, stock_cost_posting: {status: 'posted'|'not_posted'|'unavailable', reason: string, journal_entries: HposCloseReportCompCostJournalExpectedView[]}}} HposCloseReportSaleCompExpectedView */
/** @typedef {{total: string, discount: string|null, discount_basis_status: 'verified_customer_price'|'unavailable', journal_entries: HposCloseReportJournalExpectedView[], tenders: HposCloseReportSaleTenderExpectedView[], sale_id?: unknown, receipt_series?: unknown, receipt_number?: unknown, status?: unknown, activity_at?: unknown, staff_name?: unknown, staff_id?: unknown, tip?: unknown, subtotal?: string, tax?: string, operation_id?: unknown, journal_state?: unknown, comp?: HposCloseReportSaleCompExpectedView, original_sale_id?: unknown, note?: unknown}} HposCloseReportSaleExpectedView */
/** @typedef {{amount: string, entry_count: number, method?: unknown}} HposCloseReportTenderExpectedView */
/** @typedef {{expected_cash: string, counted_cash: string, variance: string, cashup_id?: unknown, staff_name?: unknown, status?: unknown, shift_id?: unknown, submitted_at?: unknown, independent_review?: unknown, reviewer_name?: unknown, reviewed_by?: unknown, operation_id?: unknown, review_operation_id?: unknown, counted_card?: unknown, decision_reason?: unknown}} HposCloseReportCashupExpectedView */
/** Drawer count rows are only container-checked; leaf values remain unknown. */
/** @typedef {{id?: unknown, count_type?: unknown, counted_cash?: unknown, operator_staff_id?: unknown, operation_id?: unknown}} HposCloseReportDrawerCountExpectedView */
/** Drawer movement rows are only container-checked; their journal rows remain unknown. */
/** @typedef {{id?: unknown, movement_type?: unknown, amount?: unknown, operation_id?: unknown, journal_entries?: unknown}} HposCloseReportDrawerMovementExpectedView */
/** @typedef {{expected_cash: string|null, counted_cash: string|null, variance: string|null, counts: HposCloseReportDrawerCountExpectedView[], drawer_movements: HposCloseReportDrawerMovementExpectedView[], period_id?: unknown, status?: unknown, opened_at?: unknown, opened_by_name?: unknown, opened_by?: unknown, independent_review?: unknown, reviewer_name?: unknown, reviewed_by?: unknown, reviewed_at?: unknown, opening_float?: unknown}} HposCloseReportDrawerPeriodExpectedView */
/** Cash movement rows have checked record/amount/container guards; other consumed fields remain unknown. */
/** @typedef {{amount: string, journal_entries: Array<{source_type?: unknown, journal_entry_id?: unknown, entry_date?: unknown}>, movement_id?: unknown, type?: unknown, created_at?: unknown, shift_id?: unknown, reason?: unknown, operation_id?: unknown, drawer_period_id?: unknown}} HposCloseReportCashMovementExpectedView */
/** @typedef {{open_balance: string, tab_id?: unknown, table_label?: unknown, opened_at?: unknown, owner_name?: unknown, owner_staff_id?: unknown, operation_id?: unknown}} HposCloseReportOpenTabExpectedView */
/** @typedef {{status: 'no_external_tenders'|'unverified_external', expected_card: string, expected_mobile_money: string, expected_mobile_money_basis: 'net_local_tender_entries_including_returns_and_voids', operator_counted_card: string|null, card_difference: string|null, external_tender_entry_count: number, mobile_money_tender_entry_count: number, evidence_only: true, provider_acknowledged: null, note?: unknown}} HposCloseReportExternalSettlementExpectedView */
/** @typedef {{business_id: string, outlet_id: string, business_date: string, report_id: string, snapshot_watermark: number, content_sha256: string, as_of: string, projection_complete: true, report_schema_version: 3, report_approval: HposCloseReportApprovalExpectedView, totals: {gross_sales: string|null, net_item_subtotal: string, refunds_and_corrections: string, net_tendered: string, discounts: string|null, tax: string, tips: string}, counts: Record<string, unknown> & {sales_without_journal: number, comps_without_journal?: number}, sales: HposCloseReportSaleExpectedView[], tenders: HposCloseReportTenderExpectedView[], cashups: HposCloseReportCashupExpectedView[], drawer_periods: HposCloseReportDrawerPeriodExpectedView[], cash_movements: HposCloseReportCashMovementExpectedView[], currently_open_tabs: HposCloseReportOpenTabExpectedView[], manager_review_gaps: string[], manager_approval_basis: string, external_settlement: HposCloseReportExternalSettlementExpectedView, business_timezone?: unknown, report_state?: unknown}} HposCloseReportExpectedView */

/** @param {number|string|null|undefined} value @param {string} currency */
const amount = (value, currency) => formatRecordedMoney(value, currency)

/** @param {HposCashupReviewExpectedView} submission */
const submissionVariance = (submission) => getCashupEvidence(submission).variance

/** @param {string|undefined} timezone */
const currentBusinessDate = (timezone) => {
  /** @param {string} zone */
  const partsFor = (zone) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date()).map((part) => [part.type, part.value]))
  try {
    const parts = partsFor(timezone || 'Africa/Gaborone')
    return `${parts.year}-${parts.month}-${parts.day}`
  } catch {
    const parts = partsFor('Africa/Gaborone')
    return `${parts.year}-${parts.month}-${parts.day}`
  }
}

const closeReportGapLabels = {
  manager_review_pending_or_not_independent: 'A cash-up or drawer period still needs an independent manager review.',
  rejected_drawer_original_cash_boundary_unavailable: 'A rejected drawer period has no safe original recount boundary, so its expected cash cannot be reconstructed.',
  closed_personal_shifts_missing_cashup: 'A closed personal Till shift with a sale or correction has no cash-up submission.',
  shift_still_open: 'A Till shift for this business date is still open.',
  open_tabs_remain: 'Open tabs remain unresolved.',
  shared_drawer_cash_unattributed: 'Cash activity is not linked to a shared drawer period.',
  pos_journal_entries_missing: 'One or more sale or refund records have no linked journal entry.',
  comp_stock_cost_evidence_unavailable: 'A complimentary sale is missing complete frozen stock-cost evidence. Ledger posting was not created automatically; resolve the stock evidence before approving this report.',
  comp_stock_cost_journal_not_posted: 'A complimentary sale has frozen stock cost but no COGS journal. Map the comp COGS expense and inventory asset accounts in the original General Ledger, then post the exact sale.',
  tax_price_basis_unavailable: 'A sale or correction is missing a verified saved customer-price snapshot. Gross sales or customer-price discounts are unavailable; report approval is blocked.',
  external_card_mobile_settlement_unverified: 'Card and mobile-money provider settlement has not been verified by this local report.'
}
/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
/** @param {unknown} value @returns {value is string} */
const isMoneyText = (value) => typeof value === 'string' && /^-?\d+(?:\.\d{1,2})?$/.test(value)
/** @param {unknown} value @returns {value is string|null} */
const isOptionalMoneyText = (value) => value === null || isMoneyText(value)
/** @param {unknown} value @returns {value is string} */
const isNonnegativeMoneyText = (value) => typeof value === 'string' && /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(value)
/** @param {unknown} value @returns {value is string} */
const isSignedMoneyText = (value) => typeof value === 'string' && /^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(value)
/** @param {unknown} value @returns {value is string|null} */
const isOptionalSignedMoneyText = (value) => value === null || isSignedMoneyText(value)
/** @param {unknown} value */
const normalizeSignedMoneyText = (value) => {
  if (!isSignedMoneyText(value)) return null
  const negative = value.startsWith('-')
  const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.')
  const cents = BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2))
  return `${negative && cents !== 0n ? '-' : ''}${whole}.${(fraction + '00').slice(0, 2)}`
}
/** @param {unknown} value */
const moneyCents = (value) => {
  if (!isNonnegativeMoneyText(value)) return null
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2))
}
/** @param {unknown} value */
const positiveMoneyText = (value) => {
  const cents = moneyCents(value)
  return cents !== null && cents > 0n
}
/** @param {unknown} value @returns {value is string} */
const isQuantityText = (value) => typeof value === 'string' && /^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(value)
/** @param {unknown} value */
const positiveQuantityText = (value) => {
  if (!isQuantityText(value)) return false
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole) * 1000000n + BigInt((fraction + '000000').slice(0, 6)) > 0n
}
/** @param {unknown} value */
const isSignedQuantityText = (value) => typeof value === 'string' && /^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(value)
/** @param {unknown} value */
const isFrozenUnitCostText = (value) => typeof value === 'string' && /^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/.test(value)
/** @param {unknown} value @param {Record<string, unknown>} sale */
const validCloseReportComp = (value, sale) => {
  if (!isRecord(value) || !Array.isArray(sale.journal_entries) || !Array.isArray(sale.tenders)
      || !isUuid(value.comp_id) || !isUuid(value.sale_line_id)
      || !isUuid(value.product_id) || !isUuid(value.operation_id)
      || value.operation_id !== sale.operation_id
      || typeof value.name !== 'string' || !value.name.trim()
      || !positiveQuantityText(value.quantity)
      || typeof value.reason !== 'string' || !value.reason.trim()
      || !positiveMoneyText(value.menu_value_discount)
      || value.tax_removed !== true || typeof value.tax_config_version !== 'number'
      || !Number.isSafeInteger(value.tax_config_version) || value.tax_config_version < 1
      || typeof value.created_at !== 'string'
      || !isUuid(sale.staff_id) || !isUuid(value.approved_by_staff_id) || value.approved_by_staff_id === sale.staff_id
      || typeof value.approved_by_name !== 'string' || !value.approved_by_name.trim()
      || !Array.isArray(value.stock_movements)
      || typeof value.stock_cost_complete !== 'boolean'
      || !['frozen_stock_movements', 'frozen_recipe_snapshot', 'unavailable'].includes(value.stock_cost_basis)) return false
  if (value.stock_cost_complete) {
    if (!isNonnegativeMoneyText(value.stock_cost) || value.stock_cost_basis === 'unavailable') return false
  } else if (value.stock_cost !== null || value.stock_cost_basis !== 'unavailable') return false
  if ((value.stock_cost_basis === 'frozen_stock_movements' && value.stock_movements.length === 0)
      || (value.stock_cost_basis === 'frozen_recipe_snapshot' && value.stock_movements.length !== 0)) return false
  if (!value.stock_movements.every((movement) => isRecord(movement)
      && isUuid(movement.stock_movement_id) && movement.product_id === value.product_id
      && isSignedQuantityText(movement.quantity_delta) && typeof movement.reason === 'string'
      && (movement.unit_cost === null || isFrozenUnitCostText(movement.unit_cost))
      && Array.isArray(movement.lot_events) && movement.lot_events.every((event) => isRecord(event)
        && isUuid(event.lot_id) && typeof event.event_kind === 'string'
        && isSignedQuantityText(event.quantity_delta)
        && (event.linked_lot_id === null || isUuid(event.linked_lot_id))))) return false
  if (value.stock_cost_basis === 'frozen_stock_movements'
      && value.stock_movements.some((movement) => movement.unit_cost === null)) return false
  if (moneyCents(sale.total) !== 0n || moneyCents(sale.subtotal) !== 0n
      || moneyCents(sale.tax) !== 0n || moneyCents(sale.tip) !== 0n
      || !isOptionalMoneyText(sale.discount)
      || moneyCents(sale.discount) !== moneyCents(value.menu_value_discount)
      || sale.tenders.length !== 0) return false
  const posting = value.stock_cost_posting
  if (!isRecord(posting) || !['posted', 'not_posted', 'unavailable'].includes(posting.status)
      || typeof posting.reason !== 'string' || posting.reason.trim().length === 0
      || !Array.isArray(posting.journal_entries)) return false
  if (posting.status !== 'posted') return posting.journal_entries.length === 0
  return value.stock_cost_complete && value.stock_cost_basis === 'frozen_stock_movements'
    && posting.journal_entries.length === 1
    && isRecord(posting.journal_entries[0])
    && isUuid(posting.journal_entries[0].journal_entry_id)
    && posting.journal_entries[0].source_type === 'pos.comp_cost'
    && typeof posting.journal_entries[0].entry_date === 'string'
    && isUuid(posting.journal_entries[0].operation_id)
    && isNonnegativeMoneyText(posting.journal_entries[0].amount)
    && moneyCents(posting.journal_entries[0].amount) === moneyCents(value.stock_cost)
    && typeof posting.journal_entries[0].debit_account_code === 'string'
    && posting.journal_entries[0].debit_account_code.length > 0
    && typeof posting.journal_entries[0].credit_account_code === 'string'
    && posting.journal_entries[0].credit_account_code.length > 0
    && posting.journal_entries[0].debit_account_code !== posting.journal_entries[0].credit_account_code
}
/** @param {unknown} counts @param {HposCloseReportSaleExpectedView[]} sales */
const validCloseReportCounts = (counts, sales) => {
  if (!isRecord(counts) || typeof counts.sales_without_journal !== 'number'
      || !Number.isSafeInteger(counts.sales_without_journal)
      || counts.sales_without_journal < 0) return false
  let unresolvedUnposted = 0
  let unpostedComps = 0
  let hasComps = false
  for (const sale of sales) {
    if (sale.comp !== undefined) hasComps = true
    if (sale.journal_entries.length !== 0) continue
    if (sale.comp === undefined) {
      unresolvedUnposted += 1
      continue
    }
    unpostedComps += 1
    if (!sale.comp.stock_cost_complete) unresolvedUnposted += 1
  }
  if (counts.sales_without_journal !== unresolvedUnposted) return false
  if (!hasComps) return counts.comps_without_journal === undefined
    || (typeof counts.comps_without_journal === 'number' && counts.comps_without_journal === 0)
  return typeof counts.comps_without_journal === 'number' && Number.isSafeInteger(counts.comps_without_journal)
    && counts.comps_without_journal === unpostedComps
}
/** @param {unknown} value */
const signedMoneyCents = (value) => {
  if (!isSignedMoneyText(value)) return null
  const negative = value.startsWith('-')
  const cents = moneyCents(negative ? value.slice(1) : value)
  return cents === null ? null : (negative ? -cents : cents)
}
/** @param {unknown} counted @param {unknown} expected @param {unknown} difference */
const mobileMoneyDifferenceMatches = (counted, expected, difference) => {
  const countedCents = signedMoneyCents(counted)
  const expectedCents = signedMoneyCents(expected)
  const differenceCents = signedMoneyCents(difference)
  return countedCents !== null && expectedCents !== null && differenceCents !== null
    && differenceCents === countedCents - expectedCents
}
/** @param {Record<string, unknown>} approval @param {HposCloseReportExpectedView} report */
const validCloseMobileMoneyEvidence = (approval, report) => {
  const status = approval?.mobile_money_count_evidence_status
  const expected = approval?.expected_mobile_money_at_count
  const counted = approval?.operator_counted_mobile_money
  const difference = approval?.mobile_money_difference
  if (status === 'not_recorded') return expected === null && counted === null && difference === null
  if (!['manager_approved_operator_count', 'stale_approval'].includes(status)
      || !isSignedMoneyText(expected) || !isSignedMoneyText(counted)
      || !mobileMoneyDifferenceMatches(counted, expected, difference)) return false
  if (status === 'manager_approved_operator_count') {
    return approval.status === 'manager_approved' && expected === report?.external_settlement?.expected_mobile_money
  }
  return approval.status === 'stale'
}
/** @param {Record<string, unknown>} approval @param {HposCloseReportExpectedView|null} report */
const validCloseMobileMoneyApprovalResult = (approval, report) => {
  if (approval?.mobile_money_count_evidence_status === 'not_recorded') {
    return approval.expected_mobile_money_at_count === null
      && approval.operator_counted_mobile_money === null
      && approval.mobile_money_difference === null
  }
  return approval?.mobile_money_count_evidence_status === 'operator_counted_unverified'
    && isSignedMoneyText(approval.expected_mobile_money_at_count)
    && (!report || approval.expected_mobile_money_at_count === report.external_settlement.expected_mobile_money)
    && isSignedMoneyText(approval.operator_counted_mobile_money)
    && mobileMoneyDifferenceMatches(approval.operator_counted_mobile_money,
      approval.expected_mobile_money_at_count, approval.mobile_money_difference)
}
/** @param {HposCloseReportExpectedView} report */
const closeReportCardTenderCount = (report) => {
  const total = report?.external_settlement?.external_tender_entry_count
  const mobile = report?.external_settlement?.mobile_money_tender_entry_count
  return Number.isSafeInteger(total) && Number.isSafeInteger(mobile) && total >= mobile && mobile >= 0
    ? total - mobile
    : null
}
/** @param {Record<string, unknown>} approval @param {HposCloseReportExpectedView} report */
const validCloseCardEvidence = (approval, report) => {
  const status = approval?.card_count_evidence_status
  const expected = approval?.expected_card_at_count
  const counted = approval?.operator_counted_card
  const difference = approval?.card_difference
  if (approval?.card_provider_acknowledged !== null || closeReportCardTenderCount(report) === null) return false
  // Historical or stale approvals may predate the card-statement field, or
  // have been prepared for a snapshot with no card tenders. Preserve them as
  // not recorded instead of rejecting the entire current report.
  if (status === 'not_recorded') return expected === null && counted === null && difference === null
  if (!['manager_approved_operator_count', 'stale_approval'].includes(status)
      || !isSignedMoneyText(expected) || !isSignedMoneyText(counted)
      || !mobileMoneyDifferenceMatches(counted, expected, difference)) return false
  if (status === 'manager_approved_operator_count') {
    return closeReportCardTenderCount(report) > 0
      && approval.status === 'manager_approved' && expected === report?.external_settlement?.expected_card
  }
  return approval.status === 'stale'
}
/** @param {Record<string, unknown>} approval @param {HposCloseReportExpectedView|null} report */
const validCloseCardApprovalResult = (approval, report) => {
  if (approval?.card_count_evidence_status === 'not_recorded') {
    if (report && closeReportCardTenderCount(report) > 0) return false
    return approval.expected_card_at_count === null && approval.operator_counted_card === null
      && approval.card_difference === null && approval.card_provider_acknowledged === null
  }
  return approval?.card_count_evidence_status === 'operator_counted_unverified'
    && approval.card_provider_acknowledged === null
    && isSignedMoneyText(approval.expected_card_at_count)
    && (!report || approval.expected_card_at_count === report.external_settlement.expected_card)
    && isSignedMoneyText(approval.operator_counted_card)
    && mobileMoneyDifferenceMatches(approval.operator_counted_card,
      approval.expected_card_at_count, approval.card_difference)
}
/** @param {HposCloseReportExpectedView} report */
const closeReportEvidenceCompletionNeeds = (report) => {
  const approval = report?.report_approval || {}
  const externalUnverified = report?.external_settlement?.status === 'unverified_external'
  const mobileCountRequired = externalUnverified
    && Number.isSafeInteger(report.external_settlement.mobile_money_tender_entry_count)
    && report.external_settlement.mobile_money_tender_entry_count > 0
  const cardCount = closeReportCardTenderCount(report)
  const cardCountRequired = externalUnverified && cardCount !== null && cardCount > 0
  const mobileFields = ['expected_mobile_money_at_count', 'operator_counted_mobile_money', 'mobile_money_difference']
  const cardFields = ['expected_card_at_count', 'operator_counted_card', 'card_difference']
  const mobileHasStoredEvidence = mobileFields.some((field) => approval[field] !== null && approval[field] !== undefined)
  const cardHasStoredEvidence = cardFields.some((field) => approval[field] !== null && approval[field] !== undefined)
  const mobileMissing = mobileCountRequired
    && !mobileHasStoredEvidence
    && (approval.mobile_money_count_evidence_status == null
      || approval.mobile_money_count_evidence_status === 'not_recorded')
  const cardMissing = cardCountRequired
    && !cardHasStoredEvidence
    && (approval.card_count_evidence_status == null
      || approval.card_count_evidence_status === 'not_recorded')
  const mobileHasValidCount = mobileCountRequired
    && approval.mobile_money_count_evidence_status === 'manager_approved_operator_count'
    && validCloseMobileMoneyEvidence(approval, report)
  const cardHasValidCount = cardCountRequired
    && approval.card_count_evidence_status === 'manager_approved_operator_count'
    && validCloseCardEvidence(approval, report)
  const mobileInvalidStoredEvidence = mobileCountRequired && !mobileMissing && !mobileHasValidCount
  const cardInvalidStoredEvidence = cardCountRequired && !cardMissing && !cardHasValidCount
  const acknowledgementMissing = externalUnverified && approval.external_settlement_acknowledged !== true
  return {
    mobileCountRequired,
    cardCountRequired,
    missingMobileCount: mobileMissing,
    missingCardCount: cardMissing,
    missingAcknowledgement: acknowledgementMissing,
    mobileHasValidCount,
    cardHasValidCount,
    hasMissingEvidence: mobileMissing || cardMissing || acknowledgementMissing,
    hasUneditableEvidence: mobileInvalidStoredEvidence || cardInvalidStoredEvidence
  }
}
const CLOSE_REPORT_APPROVAL_COMMAND = 'reports.close.approve'
const EXTERNAL_SETTLEMENT_GAP = 'external_card_mobile_settlement_unverified'
const CLOSE_REPORT_APPROVAL_RECOVERY_PREFIX = 'bar-local-close-approval:'
/** @param {HposCloseReportExpectedView} report */
const closeReportApprovalKey = (report) => `${CLOSE_REPORT_APPROVAL_RECOVERY_PREFIX}${report.business_id}:${report.outlet_id}:${report.business_date}:${report.report_id}:${report.snapshot_watermark}:${report.content_sha256}`
/** @param {unknown} value */
const isUuid = (value) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
/** @param {unknown} value @param {string} key @param {string} operationId */
const validCloseReportRecoveryMarker = (value, key, operationId) => isRecord(value)
  && value.command === CLOSE_REPORT_APPROVAL_COMMAND
  && value.operation_id === operationId && isUuid(value.operation_id)
  && isUuid(value.business_id) && isUuid(value.outlet_id)
  && /^\d{4}-\d{2}-\d{2}$/.test(String(value.business_date || ''))
  && /^[0-9a-f]{32}$/i.test(String(value.report_id || ''))
  && Number.isSafeInteger(value.snapshot_watermark) && value.snapshot_watermark >= 0
  && /^[0-9a-f]{64}$/.test(String(value.content_sha256 || ''))
  && key === closeReportApprovalKey(value)
  && (value.operation_kind === undefined
    || value.operation_kind === 'initial_report_approval'
    || value.operation_kind === 'missing_evidence_completion')
  && (value.operation_kind !== 'missing_evidence_completion'
    || (isUuid(value.supersedes_approval_id)
      && typeof value.required_mobile_money_count === 'boolean'
      && typeof value.required_card_count === 'boolean'
      && typeof value.required_acknowledgement === 'boolean'))
/** @param {string} operationId */
const findCloseReportRecoveryMarker = (operationId) => {
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index)
    if (!key?.startsWith(CLOSE_REPORT_APPROVAL_RECOVERY_PREFIX)) continue
    let value
    try { value = JSON.parse(window.localStorage.getItem(key) || 'null') } catch { continue }
    if (isRecord(value) && value.operation_id === operationId) return { key, value }
  }
  return null
}
/** @param {HposCloseReportExpectedView} report */
const findCloseReportRecoveryMarkerForReport = (report) => {
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index)
    if (!key?.startsWith(CLOSE_REPORT_APPROVAL_RECOVERY_PREFIX)) continue
    let value
    try { value = JSON.parse(window.localStorage.getItem(key) || 'null') } catch { continue }
    if (isRecord(value) && value.business_id === report.business_id
        && value.outlet_id === report.outlet_id && value.business_date === report.business_date
        && value.report_id === report.report_id && value.content_sha256 === report.content_sha256) return { key, value }
  }
  return null
}
/** @param {HposCloseReportExpectedView|null} report */
const closeReportApprovalIdentityIsCurrent = (report) => Boolean(report
  && report.report_approval?.status === 'manager_approved'
  && report.report_approval.cryptographic_signature === false
  && report.report_approval.report_id === report.report_id
  && report.report_approval.business_id === report.business_id
  && report.report_approval.outlet_id === report.outlet_id
  && report.report_approval.business_date === report.business_date
  && isUuid(report.report_approval.actor_staff_id)
  && Number.isSafeInteger(report.report_approval.snapshot_watermark)
  && report.report_approval.snapshot_watermark < report.report_approval.commit_sequence
  && report.report_approval.commit_sequence === report.snapshot_watermark
  && report.report_approval.content_sha256 === report.content_sha256
  && isUuid(report.report_approval.approval_id)
  && isUuid(report.report_approval.approved_by_staff_id)
  && report.report_approval.approved_by_staff_id !== report.report_approval.actor_staff_id
  && Number.isFinite(Date.parse(String(report.report_approval.approved_at || '')))
  && isUuid(report.report_approval.operation_id))

export default function HposCashClose() {
  const { settings } = useSettings()
  const { user } = useAuth()
  const access = useAccess()
  const canCloseCashup = canAccessCapability(access, 'pos.cashup')
  const canReadLocalReports = canAccessCapability(access, 'pos.reports')
  const localAuthority = settings?.authority_mode === 'bar_local'
  const businessId = String(settings?.business_id || settings?.businessId || settings?.id || settings?.lodge_id || user?.lodge_id || '')
  const actorStaffId = String(user?.id || '')
  const deviceId = String(settings?.device_id || '')
  const activeCloseReportScopeRef = useRef('')
  activeCloseReportScopeRef.current = `${businessId}:${settings?.outlet_id || ''}:${actorStaffId}:${deviceId}`
  const localCashupApi = useMemo(() => localAuthority ? createLocalHposCashupApi(window.api?.barLocal, {
    businessId,
    outletId: settings?.outlet_id,
    actorStaffId: user?.id,
    deviceId: settings?.device_id,
    outletName: settings?.outlet_name
  }) : null, [localAuthority, businessId,
    settings?.outlet_id, settings?.outlet_name, settings?.device_id, user?.id])
  const currency = settings?.currency || 'P'
  const [pendingCashups, setPendingCashups] = useState(/** @type {HposCashupReviewExpectedView[]} */ ([]))
  const [openTabsCount, setOpenTabsCount] = useState(/** @type {number|null} */ (null))
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reviewUnavailable, setReviewUnavailable] = useState('')
  const [notice, setNotice] = useState('')
  // Offline reads still list this device's submitted cash-ups for provisional
  // review (queued, final at sync). Only an empty offline list stays
  // unavailable — an empty device proves nothing about the server queue.
  const [provisionalReview, setProvisionalReview] = useState(false)
  const [reviewDraft, setReviewDraft] = useState(/** @type {HposCashupReviewDraft|null} */ (null))
  const [reviewAttempted, setReviewAttempted] = useState(false)
  const [savedReviewOperations, setSavedReviewOperations] = useState(/** @type {HposCashupRecoveryExpectedView[]} */ ([]))
  const [reviewNotes, setReviewNotes] = useState('')
  const [managerPin, setManagerPin] = useState('')
  const [summaryDate, setSummaryDate] = useState(() => currentBusinessDate(settings?.timezone))
  const [summaryBusy, setSummaryBusy] = useState(false)
  const [summaryError, setSummaryError] = useState('')
  const [closeReport, setCloseReport] = useState(/** @type {HposCloseReportExpectedView|null} */ (null))
  const closeReportRequest = useRef(0)
  const [reportApprovalPin, setReportApprovalPin] = useState('')
  const [reportApprovalNote, setReportApprovalNote] = useState('')
  const [operatorCountedMobileMoney, setOperatorCountedMobileMoney] = useState('')
  const [operatorCountedCard, setOperatorCountedCard] = useState('')
  const [acknowledgeExternalUnverified, setAcknowledgeExternalUnverified] = useState(false)
  const [reportApprovalBusy, setReportApprovalBusy] = useState(false)
  const [reportApprovalError, setReportApprovalError] = useState('')
  const [reportApprovalPendingId, setReportApprovalPendingId] = useState('')
  const [reportApprovalRecoveryError, setReportApprovalRecoveryError] = useState('')
  const [reportApprovalOtherPending, setReportApprovalOtherPending] = useState('')
  // Shared drawers close once per outlet; personal Till submissions above are
  // a separate flow and stay untouched.
  const [drawerOutlets, setDrawerOutlets] = useState(/** @type {HposCashupOutletExpectedView[]} */ ([]))
  const [drawerOutletId, setDrawerOutletId] = useState('')
  // Outlet setup (outlet + cash counting) now lives in Settings → Outlets.
  // This page links there; the server still enforces admin-only + zero open
  // activity for switches.

  /** @param {import('react').FocusEvent<HTMLInputElement>} event */
  const revealReviewActions = (event) => {
    const actionBar = event.currentTarget?.closest('article')?.querySelector('.hpos-cashup-review-actions')
    if (!actionBar) return
    window.requestAnimationFrame(() => actionBar.scrollIntoView({ block: 'end', behavior: 'smooth' }))
  }

  const refresh = useCallback(async () => {
    if (!canCloseCashup) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    setReviewUnavailable('')
    try {
      if (localAuthority) setSavedReviewOperations(await localCashupApi.listRecovery())
      // The IPC handler returns the database facade result consumed below; this view records that assumption only.
      const result = /** @type {HposCashupReviewListExpectedView|null|undefined} */ (localAuthority
        ? { submissions: await localCashupApi.listPending(), complete: true, offline: false }
        : await window.api?.pos?.getPendingCashupSubmissions?.())
      if (result?.success === false) throw new Error(result.error || 'Cash-up review could not be loaded.')
      if (!result || !Array.isArray(result.submissions)) throw new Error('Cash-up review returned an incomplete server response.')
      if (result.offline === true || result.complete === false) {
        if (result.submissions.length === 0) throw new Error('Cash-up review is unavailable until the server confirms the current submissions. Reconnect and refresh before relying on an empty queue.')
        setProvisionalReview(true)
      } else {
        setProvisionalReview(false)
      }
      setPendingCashups(result.submissions)
      // Unresolved-item link: open tabs must be settled before close.
      // Best-effort and never fatal to the cash-up review itself.
      try {
        const tabRows = localAuthority
          ? await loadCompleteBarList((name, filters) => window.api.barLocal.query(name, filters), 'tabs.list', { outlet_id: settings?.outlet_id, status: 'open' })
          : (await window.api?.pos?.getTabs?.({ status: 'active' })) || []
        const open = (Array.isArray(tabRows) ? tabRows : []).filter(
          (row) => !['closed', 'paid', 'cancelled', 'voided'].includes(String(row.status || '').toLowerCase()),
        )
        setOpenTabsCount(open.length)
      } catch {
        setOpenTabsCount(null)
      }
    } catch (loadError) {
      const message = loadError?.message || 'Cash-up review could not be loaded.'
      setError(message)
      setReviewUnavailable(message)
      setProvisionalReview(false)
      setPendingCashups([])
    } finally {
      setLoading(false)
    }
  }, [canCloseCashup, localAuthority, localCashupApi, settings?.outlet_id])

  const loadLocalCloseReport = useCallback(async () => {
    if (!localAuthority) return
    const requestId = ++closeReportRequest.current
    const scopeKey = activeCloseReportScopeRef.current
    const outletId = settings?.outlet_id
    const date = summaryDate
    setSummaryBusy(true)
    setSummaryError('')
    setReportApprovalError('')
    setReportApprovalRecoveryError('')
    setReportApprovalOtherPending('')
    setReportApprovalPendingId('')
    setCloseReport(null)
    setOperatorCountedMobileMoney('')
    setOperatorCountedCard('')
    try {
      if (!isUuid(businessId) || !isUuid(outletId) || !isUuid(actorStaffId) || !isUuid(deviceId)) throw new Error('The authenticated local business, outlet, operator or device could not be verified. Refresh the local Bar session before loading a close report.')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Choose one valid business date for the close report.')
      const result = await window.api?.barLocal?.query?.('reports.cashup', {
        outlet_id: outletId,
        from: date,
        to: date
      })
      const report = result?.data?.close_of_night
      const reportPriceBasisUnavailable = Array.isArray(report?.manager_review_gaps)
        && report.manager_review_gaps.includes('tax_price_basis_unavailable')
      if (!result || result.complete !== true || !Array.isArray(result.unavailable) || result.unavailable.length !== 0
          || !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark < 0
          || result.scope?.business_id !== businessId || result.scope?.outlet_id !== outletId
          || result.scope?.actor_staff_id !== actorStaffId || result.scope?.device_id !== deviceId
          || typeof result.scope?.role !== 'string'
          || !result.pagination || result.pagination.has_more !== false
          || (result.pagination.next_cursor !== null && result.pagination.next_cursor !== undefined)
          || typeof result.as_of !== 'string') {
        throw new Error('The local close report returned incomplete authenticated scope or snapshot metadata. Refresh before relying on it.')
      }
      if (!report || report.projection_complete !== true
          || report.report_schema_version !== 3
          || report.business_id !== businessId || report.outlet_id !== outletId
          || report.business_date !== date || !/^[0-9a-f]{32}$/i.test(String(report.report_id || ''))
          || report.snapshot_watermark !== result.snapshot_watermark || report.as_of !== result.as_of
          || !/^[0-9a-f]{64}$/.test(String(report.content_sha256 || ''))
          || !isRecord(report.report_approval)
          || !['unsigned', 'manager_approved', 'stale'].includes(String(report.report_approval.status || ''))
          || report.report_approval.report_id !== report.report_id
          || report.report_approval.business_id !== report.business_id
          || report.report_approval.outlet_id !== report.outlet_id
          || report.report_approval.business_date !== report.business_date
          || !Number.isSafeInteger(report.report_approval.snapshot_watermark)
          || !/^[0-9a-f]{64}$/.test(String(report.report_approval.content_sha256 || ''))
          || report.report_approval.cryptographic_signature !== false
          || typeof report.report_approval.operator_count_basis !== 'string'
          || (report.report_approval.status === 'unsigned'
            && (report.report_approval.snapshot_watermark !== report.snapshot_watermark
              || report.report_approval.content_sha256 !== report.content_sha256))
          || (report.report_approval.status === 'manager_approved'
            && (report.report_approval.snapshot_watermark > report.snapshot_watermark
              || report.report_approval.content_sha256 !== report.content_sha256
              || !Number.isSafeInteger(report.report_approval.commit_sequence)
              || report.report_approval.commit_sequence !== report.snapshot_watermark
              || !isUuid(report.report_approval.approval_id)
              || (report.report_approval.supersedes_approval_id != null
                && (!isUuid(report.report_approval.supersedes_approval_id)
                  || report.report_approval.supersedes_approval_id === report.report_approval.approval_id))
              || !isUuid(report.report_approval.approved_by_staff_id)
              || report.report_approval.approved_by_staff_id === report.report_approval.actor_staff_id
              || !isUuid(report.report_approval.operation_id)
              || typeof report.report_approval.approved_at !== 'string'))
          || !isRecord(report.totals)
          || !isOptionalMoneyText(report.totals.gross_sales)
          || !isMoneyText(report.totals.net_item_subtotal)
          || !isMoneyText(report.totals.refunds_and_corrections)
          || !isMoneyText(report.totals.net_tendered)
          || !isOptionalMoneyText(report.totals.discounts)
          || !isMoneyText(report.totals.tax) || !isMoneyText(report.totals.tips)
          || (!reportPriceBasisUnavailable && (!isMoneyText(report.totals.gross_sales) || !isMoneyText(report.totals.discounts)))
          || !Array.isArray(report.sales) || !report.sales.every((row) => isRecord(row) && isMoneyText(row.total)
            && isOptionalMoneyText(row.discount)
            && ['verified_customer_price', 'unavailable'].includes(row.discount_basis_status)
            && Array.isArray(row.journal_entries) && row.journal_entries.every((entry) => isRecord(entry)
              && isUuid(entry.journal_entry_id) && typeof entry.source_type === 'string'
              && typeof entry.entry_date === 'string' && isUuid(entry.operation_id))
            && Array.isArray(row.tenders) && row.tenders.every((tender) => isRecord(tender)
              && isUuid(tender.tender_id) && typeof tender.method === 'string' && isMoneyText(tender.amount)
              && isUuid(tender.operation_id)
              && (tender.drawer_period_id == null || isUuid(tender.drawer_period_id)))
            && (row.comp === undefined || validCloseReportComp(row.comp, row)))
          || !validCloseReportCounts(report.counts, report.sales)
          || !Array.isArray(report.tenders) || !report.tenders.every((row) => isRecord(row) && isMoneyText(row.amount) && Number.isSafeInteger(row.entry_count))
          || !Array.isArray(report.cashups) || !Array.isArray(report.drawer_periods)
          || !report.cashups.every((row) => isRecord(row) && isMoneyText(row.expected_cash) && isMoneyText(row.counted_cash) && isMoneyText(row.variance))
          || !report.drawer_periods.every((row) => isRecord(row) && isOptionalMoneyText(row.expected_cash) && isOptionalMoneyText(row.counted_cash) && isOptionalMoneyText(row.variance) && Array.isArray(row.counts) && Array.isArray(row.drawer_movements))
          || !Array.isArray(report.cash_movements) || !report.cash_movements.every((row) => isRecord(row) && isMoneyText(row.amount) && Array.isArray(row.journal_entries))
          || !Array.isArray(report.currently_open_tabs) || !report.currently_open_tabs.every((row) => isRecord(row) && isMoneyText(row.open_balance))
          || !Array.isArray(report.manager_review_gaps) || !report.manager_review_gaps.every((gap) => typeof gap === 'string')
          || typeof report.manager_approval_basis !== 'string'
          || !isRecord(report.external_settlement)
          || !['no_external_tenders', 'unverified_external'].includes(report.external_settlement.status)
           || !isSignedMoneyText(report.external_settlement.expected_card) || !isSignedMoneyText(report.external_settlement.expected_mobile_money)
          || report.external_settlement.expected_mobile_money_basis !== 'net_local_tender_entries_including_returns_and_voids'
          || !isOptionalMoneyText(report.external_settlement.operator_counted_card)
          || !isOptionalSignedMoneyText(report.external_settlement.card_difference)
           || !validCloseMobileMoneyEvidence(report.report_approval, report)
          || !validCloseCardEvidence(report.report_approval, report)
          || !Number.isSafeInteger(report.external_settlement.external_tender_entry_count)
          || !Number.isSafeInteger(report.external_settlement.mobile_money_tender_entry_count)
          || report.external_settlement.external_tender_entry_count < report.external_settlement.mobile_money_tender_entry_count
          || report.external_settlement.mobile_money_tender_entry_count < 0
          || (report.external_settlement.status === 'no_external_tenders' && report.external_settlement.external_tender_entry_count !== 0)
          || (report.external_settlement.status === 'unverified_external' && report.external_settlement.external_tender_entry_count === 0)
          || report.external_settlement.evidence_only !== true || report.external_settlement.provider_acknowledged !== null) {
        throw new Error('The local service did not return the complete close-report evidence for this request. Confirm the app and local Bar service are on the same supported version, then refresh before exporting.')
      }
      if (requestId !== closeReportRequest.current || scopeKey !== activeCloseReportScopeRef.current) return
      // Existing guards above verify the snapshot identity, totals, approvals,
      // and selected row leaves. Other consumed leaves deliberately remain
      // unknown in this expected view; this assertion adds no runtime validation.
      setCloseReport(/** @type {HposCloseReportExpectedView} */ (report))
      try {
        const open = await window.api?.barLocal?.getOpenIntents?.()
        if (!Array.isArray(open)) throw new Error('The saved local operation journal could not be checked.')
        if (requestId !== closeReportRequest.current || scopeKey !== activeCloseReportScopeRef.current) return
        const pending = open.filter((entry) => entry?.command === CLOSE_REPORT_APPROVAL_COMMAND)
        const recoveryKey = closeReportApprovalKey(report)
        const savedText = window.localStorage.getItem(recoveryKey)
        let saved = null
        if (savedText) {
          try { saved = JSON.parse(savedText) } catch { throw new Error('The saved report-approval recovery identity is invalid. Preserve it and contact the local administrator.') }
          if (!validCloseReportRecoveryMarker(saved, recoveryKey, saved?.operation_id)
              || saved.report_id !== report.report_id || saved.snapshot_watermark !== report.snapshot_watermark
              || saved.content_sha256 !== report.content_sha256 || saved.outlet_id !== report.outlet_id
              || saved.business_id !== report.business_id || saved.business_date !== report.business_date) {
            throw new Error('The saved report-approval recovery identity does not match this exact report snapshot. Preserve it and contact the local administrator.')
          }
        }
        const openWithMarker = pending.map((entry) => ({ entry, marker: findCloseReportRecoveryMarker(entry.operation_id) }))
          .find(({ marker }) => marker)
        const recoveryMarker = saved ? { key: recoveryKey, value: saved } : openWithMarker?.marker
        let recoveredOperationId = ''
        let checkedReportMarker = false
        if (recoveryMarker) {
          const marker = recoveryMarker.value
          if (!validCloseReportRecoveryMarker(marker, recoveryMarker.key, marker?.operation_id)) {
            throw new Error('The saved close-report operation marker is incomplete or inconsistent. Preserve it and contact the local administrator.')
          }
          const sameReport = marker.business_id === report.business_id
            && marker.outlet_id === report.outlet_id
            && marker.business_date === report.business_date
            && marker.report_id === report.report_id
            && marker.content_sha256 === report.content_sha256
          const alreadyProjected = sameReport
            && report.report_approval.operation_id === marker.operation_id
            && (marker.operation_kind !== 'missing_evidence_completion'
              || (report.report_approval.supersedes_approval_id === marker.supersedes_approval_id
                && report.report_approval.approval_id !== marker.supersedes_approval_id))
          if (alreadyProjected) {
            window.localStorage.removeItem(recoveryMarker.key)
            setReportApprovalPendingId('')
            checkedReportMarker = true
          } else if (sameReport && pending.some((entry) => entry.operation_id === marker.operation_id)) {
            recoveredOperationId = marker.operation_id
            setReportApprovalPendingId(marker.operation_id)
            checkedReportMarker = true
          } else if (saved) {
            throw new Error('The saved report approval has no matching confirmed result or unresolved operation. Preserve its exact identity for local administrator reconciliation.')
          }
        }
        if (!checkedReportMarker) {
          const reportMarker = findCloseReportRecoveryMarkerForReport(report)
          if (reportMarker) {
            const marker = reportMarker.value
            if (!validCloseReportRecoveryMarker(marker, reportMarker.key, marker?.operation_id)) {
              throw new Error('The saved report-approval marker for this business date is invalid. Preserve it for local administrator reconciliation.')
            }
            const alreadyProjected = report.report_approval.operation_id === marker.operation_id
              && (marker.operation_kind !== 'missing_evidence_completion'
                || (report.report_approval.supersedes_approval_id === marker.supersedes_approval_id
                  && report.report_approval.approval_id !== marker.supersedes_approval_id))
            if (alreadyProjected) {
              window.localStorage.removeItem(reportMarker.key)
              setReportApprovalPendingId('')
            } else if (pending.some((entry) => entry.operation_id === marker.operation_id)) {
              recoveredOperationId = marker.operation_id
              setReportApprovalPendingId(marker.operation_id)
            } else {
              setReportApprovalRecoveryError('A saved close-report operation for this business date is neither listed as unresolved nor reflected in the report. Do not submit another approval; preserve the exact operation for local administrator reconciliation.')
            }
          }
        }
        const other = pending.find((entry) => entry.operation_id !== recoveredOperationId)
        if (other) setReportApprovalOtherPending(other.operation_id)
      } catch (recoveryError) {
        setReportApprovalRecoveryError(recoveryError?.message || 'The saved report-approval operation could not be checked. Do not start another approval yet.')
      }
    } catch (cause) {
      if (requestId === closeReportRequest.current && scopeKey === activeCloseReportScopeRef.current) {
        setSummaryError(cause?.message || 'The local close report could not be loaded. Refresh the local service and try again.')
      }
    } finally {
      if (requestId === closeReportRequest.current && scopeKey === activeCloseReportScopeRef.current) setSummaryBusy(false)
    }
  }, [actorStaffId, businessId, deviceId, localAuthority, settings?.outlet_id, summaryDate])

  const recoverSavedReportApproval = async (operationId, expectedReport = null) => {
    if (!isUuid(operationId) || reportApprovalBusy) return
    setReportApprovalBusy(true)
    setReportApprovalError('')
    try {
      const foundMarker = findCloseReportRecoveryMarker(operationId)
      const fallbackKey = expectedReport ? closeReportApprovalKey(expectedReport) : ''
      let savedOperation = foundMarker?.value || null
      let recoveryKey = foundMarker?.key || ''
      if (!savedOperation && fallbackKey) {
        try { savedOperation = JSON.parse(window.localStorage.getItem(fallbackKey) || 'null') } catch { /* exact operation result below remains authoritative */ }
        if (savedOperation) recoveryKey = fallbackKey
      }
      if (savedOperation && !validCloseReportRecoveryMarker(savedOperation, recoveryKey, operationId)) {
        throw new Error('The saved close-report operation marker does not match the exact operation ID and snapshot. Preserve it for local administrator reconciliation.')
      }
      if (expectedReport && savedOperation
          && (savedOperation.business_id !== expectedReport.business_id
            || savedOperation.outlet_id !== expectedReport.outlet_id
            || savedOperation.business_date !== expectedReport.business_date
            || savedOperation.report_id !== expectedReport.report_id
            || savedOperation.content_sha256 !== expectedReport.content_sha256)) {
        throw new Error('The saved close-report operation marker belongs to another business, outlet, date or report. Preserve it for local administrator reconciliation.')
      }
      const isEvidenceCompletion = savedOperation?.operation_kind === 'missing_evidence_completion'
      const resultIdentity = savedOperation || expectedReport
      const expectedReportForResult = expectedReport && resultIdentity
        && expectedReport.snapshot_watermark === resultIdentity.snapshot_watermark
        && expectedReport.content_sha256 === resultIdentity.content_sha256
        ? expectedReport
        : null
      if (expectedReport && savedOperation
          && expectedReport.report_approval.operation_id === operationId
          && (!isEvidenceCompletion
            || (expectedReport.report_approval.supersedes_approval_id === savedOperation.supersedes_approval_id
              && expectedReport.report_approval.approval_id !== savedOperation.supersedes_approval_id))) {
        if (recoveryKey) window.localStorage.removeItem(recoveryKey)
        setReportApprovalPendingId('')
        setReportApprovalOtherPending('')
        await loadLocalCloseReport()
        return
      }
      if (isEvidenceCompletion && (!savedOperation || !isUuid(savedOperation.supersedes_approval_id))) {
        throw new Error('The exact saved predecessor approval identity is unavailable. Keep the operation unresolved for local administrator reconciliation.')
      }
      const result = await window.api?.barLocal?.retryOperation?.(operationId)
      if (result?.outcome === 'refused') {
        // The report watermark can advance after a committed approval, so the
        // exact marker may be stored under an older snapshot key. Remove only
        // the marker we validated for this exact terminal refusal.
        if (recoveryKey) window.localStorage.removeItem(recoveryKey)
        setReportApprovalPendingId('')
        setReportApprovalOtherPending('')
        throw new Error(result?.error?.message || 'The local authority refused this saved report approval. Refresh the report and review its current state.')
      }
      if (result?.outcome !== 'committed_local') {
        throw new Error(result?.error?.message || 'The saved report approval is not confirmed. Retry this same operation ID; do not start a second approval.')
      }
      const approved = result?.result
      const legacyCardEvidenceAbsent = isRecord(approved)
        && ['card_count_evidence_status', 'expected_card_at_count', 'operator_counted_card', 'card_difference', 'card_provider_acknowledged']
          .every((field) => !Object.prototype.hasOwnProperty.call(approved, field))
      if (!isRecord(approved) || approved.status !== 'manager_approved'
          || approved.cryptographic_signature !== false || !isUuid(approved.operation_id)
          || approved.operation_id !== operationId
          || (resultIdentity && (approved.report_id !== resultIdentity.report_id
            || approved.outlet_id !== resultIdentity.outlet_id
            || approved.business_id !== resultIdentity.business_id
            || approved.business_date !== resultIdentity.business_date
            || approved.snapshot_watermark !== resultIdentity.snapshot_watermark
             || approved.content_sha256 !== resultIdentity.content_sha256))
          || !validCloseMobileMoneyApprovalResult(approved, expectedReportForResult)) {
        throw new Error('The local authority did not confirm approval for this exact report identity. Keep the saved operation and ask the local administrator to reconcile it.')
      }
      // A result already committed before this additive projection was introduced
      // remains recoverable by its original operation ID. Its later report read
      // will show card comparison as not recorded; it is never upgraded silently.
      if (!validCloseCardApprovalResult(approved, expectedReportForResult) && !legacyCardEvidenceAbsent) {
        throw new Error('The local authority did not confirm the card statement comparison for this exact saved report operation.')
      }
      if (isEvidenceCompletion && savedOperation) {
        const supersededApprovalId = savedOperation.supersedes_approval_id
        const priorEvidenceNeeds = expectedReportForResult
          ? closeReportEvidenceCompletionNeeds(expectedReportForResult)
          : null
        if (!isUuid(supersededApprovalId)
            || !isUuid(approved.approval_id)
            || approved.approval_id === supersededApprovalId
            || approved.supersedes_approval_id !== supersededApprovalId
            || (savedOperation.required_mobile_money_count && approved.mobile_money_count_evidence_status !== 'operator_counted_unverified')
            || (savedOperation.required_card_count && approved.card_count_evidence_status !== 'operator_counted_unverified')
            || (savedOperation.required_acknowledgement && approved.external_settlement_acknowledged !== true)
            || (priorEvidenceNeeds && (savedOperation.required_mobile_money_count !== priorEvidenceNeeds.mobileCountRequired
              || savedOperation.required_card_count !== priorEvidenceNeeds.cardCountRequired
              || savedOperation.required_acknowledgement !== (expectedReportForResult.external_settlement.status === 'unverified_external')
              || (priorEvidenceNeeds.mobileHasValidCount
                && approved.operator_counted_mobile_money !== expectedReportForResult.report_approval.operator_counted_mobile_money)
              || (priorEvidenceNeeds.cardHasValidCount
                && approved.operator_counted_card !== expectedReportForResult.report_approval.operator_counted_card)))) {
          throw new Error('The saved evidence-completion operation did not confirm the exact missing-evidence addition and previous approval identity. Keep this operation unresolved for reconciliation.')
        }
      }
      if (recoveryKey) window.localStorage.removeItem(recoveryKey)
      setReportApprovalPendingId('')
      setReportApprovalOtherPending('')
      setReportApprovalPin('')
      setReportApprovalNote('')
      setOperatorCountedMobileMoney('')
      setOperatorCountedCard('')
      setAcknowledgeExternalUnverified(false)
      await loadLocalCloseReport()
    } catch (cause) {
      setReportApprovalError(cause?.message || 'The saved report approval could not be confirmed. Keep its original operation ID and retry again.')
    } finally {
      setReportApprovalBusy(false)
    }
  }

  const approveLocalCloseReport = async ({ completeMissingEvidence = false } = {}) => {
    if (!closeReportIsCurrent || !closeReport || reportApprovalBusy || summaryBusy) return
    if (reportApprovalPendingId) {
      await recoverSavedReportApproval(reportApprovalPendingId, closeReport)
      return
    }
    const evidenceNeeds = closeReportEvidenceCompletionNeeds(closeReport)
    if (completeMissingEvidence) {
      if (closeReport.report_approval.status !== 'manager_approved'
          || !closeReportApprovalIdentityIsCurrent(closeReport)
          || !evidenceNeeds.hasMissingEvidence || evidenceNeeds.hasUneditableEvidence) {
        setReportApprovalError('Only missing card/mobile comparison or acknowledgement evidence on the current approved snapshot can be completed here. Refresh the report; existing evidence cannot be edited.')
        return
      }
    } else if (closeReport.report_approval.status === 'manager_approved') {
      setReportApprovalError('This snapshot already has an approval. Use the missing-evidence completion action only when the current report identifies an unrecorded required comparison.')
      return
    }
    const localGaps = closeReport.manager_review_gaps.filter((gap) => gap !== EXTERNAL_SETTLEMENT_GAP)
    if (closeReport.report_state !== 'manager_reviews_complete' || localGaps.length) {
      setReportApprovalError('Resolve the local cash, Till, tab, journal and review gaps before requesting report approval.')
      return
    }
    const externalUnverified = closeReport.external_settlement.status === 'unverified_external'
    const mobileMoneyCountRequired = externalUnverified && closeReport.external_settlement.mobile_money_tender_entry_count > 0
    const cardTenderCount = closeReportCardTenderCount(closeReport)
    const cardCountRequired = externalUnverified && cardTenderCount !== null && cardTenderCount > 0
    const countedMobileMoneyText = operatorCountedMobileMoney.trim()
    const existingMobileMoney = completeMissingEvidence && evidenceNeeds.mobileHasValidCount
      ? closeReport.report_approval.operator_counted_mobile_money
      : null
    const countedMobileMoney = existingMobileMoney ?? (countedMobileMoneyText ? normalizeSignedMoneyText(countedMobileMoneyText) : null)
    const countedCardText = operatorCountedCard.trim()
    const existingCard = completeMissingEvidence && evidenceNeeds.cardHasValidCount
      ? closeReport.report_approval.operator_counted_card
      : null
    const countedCard = existingCard ?? (countedCardText ? normalizeSignedMoneyText(countedCardText) : null)
    const externalAcknowledged = externalUnverified && (completeMissingEvidence
      ? closeReport.report_approval.external_settlement_acknowledged === true || acknowledgeExternalUnverified
      : acknowledgeExternalUnverified)
    if (externalUnverified !== externalAcknowledged) {
      setReportApprovalError(externalUnverified
        ? 'Acknowledge that external card or mobile-provider settlement is still unverified before requesting approval.'
        : 'Refresh the report before requesting approval.')
      return
    }
    if (countedMobileMoneyText && !countedMobileMoney) {
      setReportApprovalError('Enter the signed mobile-money statement net from -999999999999.99 to 999999999999.99, with up to two decimal places, or leave it blank.')
      return
    }
    if (mobileMoneyCountRequired && !countedMobileMoney) {
      setReportApprovalError('Enter the operator-counted mobile-money statement total before requesting manager approval. This does not confirm provider settlement.')
      return
    }
    if (countedCardText && !countedCard) {
      setReportApprovalError('Enter the signed card statement net from -999999999999.99 to 999999999999.99, with up to two decimal places, or leave it blank.')
      return
    }
    if (cardCountRequired && !countedCard) {
      setReportApprovalError('Enter the operator-counted card statement total before requesting manager approval. This does not confirm provider settlement.')
      return
    }
    if (cardTenderCount === 0 && countedCard) {
      setReportApprovalError('This report has no local card tenders to compare. Refresh before entering a card statement amount.')
      return
    }
    if (!/^\d{4,12}$/.test(reportApprovalPin)) {
      setReportApprovalError('Enter a different authorized manager’s PIN. The signed-in operator cannot approve their own report request.')
      return
    }

    setReportApprovalBusy(true)
    setReportApprovalError('')
    let operationId = ''
    let operationDispatched = false
    const recoveryKey = closeReportApprovalKey(closeReport)
    try {
      const bridge = window.api?.barLocal
      if (!bridge?.requestApprovalForCommand || !bridge?.command || !bridge?.getOpenIntents || !bridge?.retryOperation) {
        throw new Error('The local report-approval command and recovery bridge are unavailable. No approval was submitted.')
      }
      const open = await bridge.getOpenIntents()
      if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No report approval was submitted.')
      const unresolved = open[0]
      if (unresolved) {
        if (unresolved.command === CLOSE_REPORT_APPROVAL_COMMAND) {
          setReportApprovalOtherPending(unresolved.operation_id)
          throw new Error('A saved report approval is still unresolved. Retry that exact operation before requesting another approval.')
        }
        throw new Error(`Resolve the earlier saved local operation (${unresolved.command || 'local operation'}) before approving this report.`)
      }

      operationId = crypto.randomUUID()
      const payload = {
        outlet_id: closeReport.outlet_id,
        business_date: closeReport.business_date,
        report_id: closeReport.report_id,
        snapshot_watermark: closeReport.snapshot_watermark,
        content_sha256: closeReport.content_sha256,
        note: reportApprovalNote.trim() || null,
        acknowledge_external_unverified: externalAcknowledged,
        operator_counted_mobile_money: externalUnverified && mobileMoneyCountRequired ? countedMobileMoney : null,
        operator_counted_card: externalUnverified && cardCountRequired ? countedCard : null
      }
      window.localStorage.setItem(recoveryKey, JSON.stringify({
        command: CLOSE_REPORT_APPROVAL_COMMAND,
        operation_kind: completeMissingEvidence ? 'missing_evidence_completion' : 'initial_report_approval',
        operation_id: operationId,
        business_id: closeReport.business_id,
        outlet_id: closeReport.outlet_id,
        business_date: closeReport.business_date,
        report_id: closeReport.report_id,
        snapshot_watermark: closeReport.snapshot_watermark,
        content_sha256: closeReport.content_sha256,
        supersedes_approval_id: completeMissingEvidence ? closeReport.report_approval.approval_id : null,
        ...(completeMissingEvidence ? {
          required_mobile_money_count: mobileMoneyCountRequired,
          required_card_count: cardCountRequired,
          required_acknowledgement: externalUnverified
        } : {})
      }))
      const approval = await bridge.requestApprovalForCommand({
        command: CLOSE_REPORT_APPROVAL_COMMAND,
        payload,
        pin: reportApprovalPin,
        operation_id: operationId
      })
      if (!isUuid(approval?.approval_id)) throw new Error('The second manager’s approval was not confirmed. No report decision was submitted.')

      operationDispatched = true
      setReportApprovalPendingId(operationId)
      const result = await bridge.command({
        command: CLOSE_REPORT_APPROVAL_COMMAND,
        operation_id: operationId,
        payload: { ...payload, approval_id: approval.approval_id }
      })
      if (result?.outcome === 'refused') {
        window.localStorage.removeItem(recoveryKey)
        setReportApprovalPendingId('')
        throw new Error(result?.error?.message || 'The local authority refused this report approval. Refresh the current report before trying again.')
      }
      if (result?.outcome !== 'committed_local') {
        throw new Error(result?.error?.message || 'The report approval outcome is uncertain. Retry the saved operation ID; do not submit another approval.')
      }
      const approved = result?.result
      if (!isRecord(approved) || approved.status !== 'manager_approved'
          || approved.cryptographic_signature !== false || approved.operation_id !== operationId
          || approved.report_id !== closeReport.report_id || approved.business_id !== closeReport.business_id
          || approved.outlet_id !== closeReport.outlet_id || approved.business_date !== closeReport.business_date
          || approved.snapshot_watermark !== closeReport.snapshot_watermark
          || approved.content_sha256 !== closeReport.content_sha256 || !isUuid(approved.approval_id)
          || !isUuid(approved.approved_by_staff_id)
          || !validCloseMobileMoneyApprovalResult(approved, closeReport)
          || approved.operator_counted_mobile_money !== payload.operator_counted_mobile_money
          || !Object.prototype.hasOwnProperty.call(approved, 'card_count_evidence_status')
          || !validCloseCardApprovalResult(approved, closeReport)
          || approved.operator_counted_card !== payload.operator_counted_card
          || approved.external_settlement_acknowledged !== payload.acknowledge_external_unverified
          || (completeMissingEvidence && (approved.approval_id === closeReport.report_approval.approval_id
            || approved.supersedes_approval_id !== closeReport.report_approval.approval_id))) {
        throw new Error('The local authority did not confirm approval for this exact report snapshot. Keep the saved operation and recover its result.')
      }
      window.localStorage.removeItem(recoveryKey)
      setReportApprovalPendingId('')
      setReportApprovalNote('')
      setOperatorCountedMobileMoney('')
      setOperatorCountedCard('')
      setAcknowledgeExternalUnverified(false)
      await loadLocalCloseReport()
    } catch (cause) {
      if (!operationDispatched && operationId) {
        try { window.localStorage.removeItem(recoveryKey) } catch { /* the failed request remains visible */ }
      }
      setReportApprovalError(cause?.message || 'Report approval could not be confirmed. Refresh and resolve any saved operation before retrying.')
    } finally {
      setReportApprovalPin('')
      setReportApprovalBusy(false)
    }
  }

  const retryOtherReportApproval = async () => {
    if (reportApprovalOtherPending) await recoverSavedReportApproval(reportApprovalOtherPending)
  }

  useEffect(() => {
    closeReportRequest.current += 1
    setCloseReport(null)
    setSummaryError('')
    setSummaryBusy(false)
    setReportApprovalError('')
    setReportApprovalRecoveryError('')
    setReportApprovalPendingId('')
    setReportApprovalOtherPending('')
    setReportApprovalPin('')
  }, [actorStaffId, businessId, deviceId, localAuthority, settings?.outlet_id])

  const closeReportIsCurrent = Boolean(closeReport
    && closeReport.business_id === businessId
    && closeReport.outlet_id === settings?.outlet_id
    && closeReport.business_date === summaryDate)

  const closeReportApprovalIdentityCurrent = closeReportApprovalIdentityIsCurrent(closeReport)
  const closeReportEvidenceNeeds = closeReport ? closeReportEvidenceCompletionNeeds(closeReport) : null
  const closeReportApprovalIsCurrent = Boolean(closeReportApprovalIdentityCurrent
    && (closeReport.external_settlement.status === 'unverified_external'
      ? closeReport.report_approval.external_settlement_acknowledged === true
      : closeReport.report_approval.external_settlement_acknowledged === false)
    && (closeReport.external_settlement.status !== 'unverified_external'
      || closeReport.external_settlement.mobile_money_tender_entry_count === 0
      || closeReport.report_approval.mobile_money_count_evidence_status === 'manager_approved_operator_count')
    && (closeReport.external_settlement.status !== 'unverified_external'
      || closeReportCardTenderCount(closeReport) === 0
      || closeReport.report_approval.card_count_evidence_status === 'manager_approved_operator_count')
    && Number.isFinite(Date.parse(String(closeReport.report_approval.approved_at || '')))
    && isUuid(closeReport.report_approval.operation_id))
  const closeReportEvidenceCompletionAvailable = Boolean(closeReportIsCurrent
    && closeReportApprovalIdentityCurrent
    && closeReportEvidenceNeeds?.hasMissingEvidence
    && !closeReportEvidenceNeeds.hasUneditableEvidence
    && closeReport?.report_state === 'manager_reviews_complete'
    && closeReport.manager_review_gaps.every((gap) => gap === EXTERNAL_SETTLEMENT_GAP))

  const saveLocalCloseReport = () => {
    if (!closeReportIsCurrent || !closeReportApprovalIsCurrent || !closeReport) return
    const contents = JSON.stringify({ schema_version: 1, close_of_night: closeReport }, null, 2)
    const blobUrl = URL.createObjectURL(new Blob([contents], { type: 'application/json;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = blobUrl
    link.download = `close-of-night-${closeReport.business_date}-${closeReport.outlet_id}-${closeReport.report_id}.json`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 0)
  }

  useEffect(() => { refresh() }, [refresh])

  // Venue cash models drive which queues show: an all-drawer bar sees only
  // Drawer close, an all-pouches bar sees only personal reviews. A queue is
  // hidden only when no outlet uses its model AND nothing is still waiting in
  // it — an older cash-up from before a model switch always stays surfaced.
  const [allOutlets, setAllOutlets] = useState(/** @type {HposCashupOutletExpectedView[]} */ ([]))
  const [outletsLoaded, setOutletsLoaded] = useState(false)
  useEffect(() => {
    let active = true
    if (localAuthority) {
      const localOutlet = settings?.outlet_id ? [{
        id: settings.outlet_id,
        name: settings.outlet_name || 'Bar outlet',
        cash_model: settings.cash_model || null
      }] : []
      setAllOutlets(localOutlet)
      const shared = localOutlet.filter((row) => row.cash_model === 'shared_drawer')
      setDrawerOutlets(shared)
      setDrawerOutletId(shared[0]?.id || '')
      setOutletsLoaded(true)
      return () => { active = false }
    }
    window.api?.outlets?.getAll?.().then((rows) => {
      if (!active) return
      const all = Array.isArray(rows) ? rows : []
      const shared = all.filter((row) => row?.cash_model === 'shared_drawer')
      setAllOutlets(all)
      setDrawerOutlets(shared)
      setDrawerOutletId((current) => current && shared.some((row) => row.id === current) ? current : shared[0]?.id || '')
      setOutletsLoaded(true)
    }).catch(() => { if (active) { setAllOutlets([]); setDrawerOutlets([]); setDrawerOutletId('') } })
    return () => { active = false }
  }, [localAuthority, settings?.outlet_id, settings?.outlet_name, settings?.cash_model])
  const hasPersonalOutlets = allOutlets.some((row) => row?.cash_model === 'personal_bank' || row?.cash_model === 'personal')
  const cashModelsVerified = outletsLoaded && allOutlets.length > 0 && allOutlets.every((row) => ['shared_drawer', 'personal_bank', 'personal'].includes(String(row?.cash_model || '')))
  const hasSharedOutlets = drawerOutlets.length > 0
  // Money-reviews summary: personal awaiting comes from the pending list;
  // drawer awaiting comes from one lightweight state read per shared outlet
  // (same getDrawerPeriodState contract the drawer card uses, offline-first).
  // Counts never merge money — they only tell the manager where to scroll.
  const [drawerReviewCounts, setDrawerReviewCounts] = useState({ awaiting: 0, open: 0, loaded: false })
  // Older drawer counts from before a model switch: a non-shared outlet can
  // still hold an open or submitted period, and hiding it would bury money.
  const [olderDrawers, setOlderDrawers] = useState(/** @type {HposCashupOlderDrawerExpectedView[]} */ ([]))
  useEffect(() => {
    let active = true
    if (!outletsLoaded) return () => { active = false }
    if (localAuthority) {
      if (!user?.id) {
        setDrawerReviewCounts({ awaiting: 0, open: 0, loaded: false })
        setOlderDrawers([])
        return () => { active = false }
      }
      setDrawerReviewCounts({ awaiting: 0, open: 0, loaded: false })
      setOlderDrawers([])
      Promise.all(drawerOutlets.map(async (outlet) => {
        try {
          const api = createLocalHposDrawerApi(window.api?.barLocal, { outletId: outlet.id, actorId: user.id })
          const state = await api.read()
          return { outlet, period: state.period || null }
        } catch {
          return { outlet, period: 'unknown' }
        }
      })).then((states) => {
        if (!active) return
        let awaiting = 0
        let open = 0
        for (const { period } of states) {
          if (period === 'unknown' || !period) continue
          if (period.status === 'submitted') awaiting += 1
          else if (period.status === 'open' || period.status === 'rejected') open += 1
        }
        setDrawerReviewCounts({ awaiting, open, loaded: true })
      })
      return () => { active = false }
    }
    if (allOutlets.length === 0) {
      setDrawerReviewCounts({ awaiting: 0, open: 0, loaded: true })
      setOlderDrawers([])
      return () => { active = false }
    }
    setDrawerReviewCounts({ awaiting: 0, open: 0, loaded: false })
    setOlderDrawers([])
    Promise.all(allOutlets.map((outlet) =>
      window.api?.pos?.getDrawerPeriodState?.(outlet.id)?.then((result) => ({ outlet, period: result?.success ? result?.period || null : 'unknown' })).catch(() => ({ outlet, period: 'unknown' })),
    )).then((states) => {
      if (!active) return
      let awaiting = 0
      let open = 0
      const older = []
      for (const { outlet, period } of states) {
        if (period === 'unknown' || !period) continue
        const shared = outlet?.cash_model === 'shared_drawer'
        if (period.status === 'submitted') {
          if (shared) awaiting += 1
          else older.push({ outletId: outlet.id, outletName: outlet.name || 'Service outlet', status: period.status })
        } else if (period.status === 'open' || period.status === 'rejected') {
          if (shared) open += 1
          else older.push({ outletId: outlet.id, outletName: outlet.name || 'Service outlet', status: period.status })
        }
      }
      setDrawerReviewCounts({ awaiting, open, loaded: true })
      setOlderDrawers(older)
    })
    return () => { active = false }
  }, [allOutlets, outletsLoaded, localAuthority, drawerOutlets, user?.id])
  // Visibility: a queue shows when its model is in use, or when older items
  // from before a switch still wait. Loading and unknown outlets fail open to
  // today's layout so nothing flickers away before the truth arrives.
  const showPersonal = loading || !outletsLoaded || (localAuthority && !cashModelsVerified) || hasPersonalOutlets || pendingCashups.length > 0
  const showDrawer = hasSharedOutlets || olderDrawers.length > 0
  const olderPersonal = outletsLoaded && !hasPersonalOutlets && pendingCashups.length > 0
  const allSharedVenue = cashModelsVerified && allOutlets.every((row) => row?.cash_model === 'shared_drawer')
  const allPersonalVenue = cashModelsVerified && !hasSharedOutlets && olderDrawers.length === 0
  const personalSectionRef = useRef(null)
  const drawerSectionRef = useRef(null)
  const scrollToSection = (ref) => {
    try {
      ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    } catch {
      /* scroll is best-effort */
    }
  }

  const beginReview = (submission, decision) => {
    if (localAuthority && (savedReviewOperations.length > 0 || reviewAttempted)) {
      setError('Recover the saved cash-up review with its original operation before starting another decision.')
      return
    }
    setError('')
    setNotice('')
    setReviewNotes('')
    setManagerPin('')
    setReviewAttempted(false)
    setReviewDraft({ submission, decision, operationId: crypto.randomUUID() })
  }

  const recoverReview = async (operationId) => {
    if (busy) return
    setBusy(true)
    let failure = ''
    try {
      await localCashupApi.recover(operationId)
      setReviewDraft(null)
      setReviewAttempted(false)
      setManagerPin('')
      setNotice('The saved cash-up review is confirmed by the local authority.')
    } catch (cause) {
      failure = cause?.message || 'The saved cash-up review is still unresolved. Keep the original operation and retry after restoring the local service.'
      if (cause?.outcome === 'refused') {
        setReviewDraft(null)
        setReviewAttempted(false)
      }
    } finally {
      await refresh()
      if (failure) setError(failure)
      setBusy(false)
    }
  }

  const review = async () => {
    const submission = reviewDraft?.submission
    const decision = reviewDraft?.decision
    if (!submission || !decision || busy) return
    if (!managerPin.trim()) {
      setError('Enter the reviewing manager PIN.')
      return
    }
    if (localAuthority && !/^\d{4,12}$/.test(managerPin.trim())) {
      setError('Enter the reviewing manager PIN using 4–12 digits.')
      return
    }
    if (decision === 'reject' && !reviewNotes.trim()) {
      setError('Enter a correction note before returning this cash-up.')
      return
    }
    // Server totals are unavailable offline, so a provisional approval accepts
    // the counted cash sight-unseen against them. The queue replays the same
    // authoritative review at sync, where the numbers reconcile — the banner
    // above says exactly this, so the approval is never mistaken for final.
    if (decision === 'approve' && !cashupApprovalAllowed(submission) && !provisionalReview) {
      setError('Approval blocked: expected and counted cash must both be recorded before this cash-up can be approved. Return it for correction.')
      return
    }
    setBusy(true)
    setError('')
    if (localAuthority) setReviewAttempted(true)
    try {
      const result = localAuthority
        ? await localCashupApi.review({
          cashupId: submission.id,
          decision: decision === 'approve' ? 'approved' : 'rejected',
          reason: reviewNotes.trim(),
          pin: managerPin.trim(),
          operationId: reviewDraft.operationId
        })
        : await window.api?.pos?.reviewCashupSubmission?.({
          submission_id: submission.id,
          decision,
          notes: reviewNotes.trim() || null,
          manager_pin: managerPin.trim(),
        })
      if (localAuthority ? result?.outcome !== 'committed_local' : !result?.success) {
        throw Object.assign(new Error(result?.error?.message || result?.error || 'Cash-up review could not be saved.'), { outcome: result?.outcome })
      }
      if (result?.offline) {
        setNotice(decision === 'approve'
          ? 'Approval saved on this device and queued. The Till shift closure becomes final when sync confirms it against server totals.'
          : 'Return saved on this device and queued. It becomes final when sync confirms it.')
      } else {
        setNotice(decision === 'approve' ? 'Cash-up approved and the Till shift is closed.' : 'Cash-up returned to the operator for correction.')
      }
      setReviewDraft(null)
      setReviewAttempted(false)
      setReviewNotes('')
      setManagerPin('')
      await refresh()
    } catch (reviewError) {
      setError(reviewError?.message || 'Cash-up review could not be saved.')
      if (localAuthority && reviewError?.outcome === 'refused') {
        setReviewDraft((draft) => draft ? { ...draft, operationId: crypto.randomUUID() } : draft)
        setReviewAttempted(false)
      }
      if (localAuthority && reviewError?.outcome === 'not_sent') setReviewAttempted(false)
    } finally {
      setBusy(false)
    }
  }

  const dailyCloseSummary = async (print = false) => {
    if (summaryBusy) return
    if (localAuthority) {
      setError('The certified daily-close PDF is pending local report/export integration. No cloud export was requested.')
      return
    }
    setSummaryBusy(true); setError(''); setNotice('')
    try {
      const result = await window.api?.pos?.exportDailyCloseSummaryPdf?.({ date: summaryDate, print })
      if (!result?.success) throw new Error(result?.error || 'The certified daily-close summary could not be created.')
      setNotice(print ? 'Certified daily-close summary sent to the printer.' : `Certified daily-close summary saved${result.filePath ? `: ${result.filePath}` : '.'}`)
    } catch (summaryError) { setError(summaryError?.message || 'The certified daily-close summary could not be created.') }
    finally { setSummaryBusy(false) }
  }

  const reviewEvidence = reviewDraft ? getCashupEvidence(reviewDraft.submission) : null

  if (!canCloseCashup && !(localAuthority && canReadLocalReports)) {
    return <div className="hpos-page-frame hpos-service-cash">
      <HposPageHero eyebrow="Money control" title="Cash & close" description="Operators submit a physical cash count in My Cash-up. A supervisor or manager reviews the server-calculated result." />
      <HposNotice tone="warning">You can submit your own cash-up, but you do not have permission to review or close another operator’s Till shift.</HposNotice>
    </div>
  }

  return <div className="hpos-page-frame hpos-service-cash">
    <HposPageHero
      eyebrow="Money control"
      title="Cash & close"
      description={!canCloseCashup ? 'Read the local business-date cash and sales report for this outlet.' : allSharedVenue ? 'Review the shared drawer count against the server total.' : allPersonalVenue ? "Review each seller's cash-up against server-confirmed Till totals." : 'Review submitted physical cash counts against the server-confirmed Till totals. This page does not create a second drawer ledger.'}
      actions={<div className="hpos-service-hero-actions">{localAuthority ? <span className="hpos-report-group" aria-label="Local close report"><label>Business date<input type="date" value={summaryDate} onChange={(event) => { closeReportRequest.current += 1; setCloseReport(null); setSummaryError(''); setSummaryBusy(false); setReportApprovalError(''); setReportApprovalPendingId(''); setReportApprovalOtherPending(''); setSummaryDate(event.target.value) }} disabled={summaryBusy || reportApprovalBusy} /></label><HposButton icon={RefreshCw} onClick={loadLocalCloseReport} disabled={summaryBusy || reportApprovalBusy || !settings?.outlet_id}>{summaryBusy ? 'Loading…' : 'Load close report'}</HposButton></span> : <span className="hpos-report-group" aria-label="Daily report"><label>Report date<input type="date" value={summaryDate} onChange={(event) => setSummaryDate(event.target.value)} disabled={summaryBusy} /></label><HposButton icon={WalletCards} onClick={() => dailyCloseSummary(false)} disabled={summaryBusy}>{summaryBusy ? 'Building…' : 'Save report PDF'}</HposButton><HposButton icon={WalletCards} onClick={() => dailyCloseSummary(true)} disabled={summaryBusy}>Print report</HposButton></span>}{canCloseCashup && <HposButton icon={RefreshCw} onClick={refresh} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</HposButton>}</div>}
    />
    {error && <HposNotice tone="error">{error}</HposNotice>}
    {localAuthority && <section className="hpos-cashup-review" aria-label="Local close of night report">
      <div><p className="hpos-eyebrow">Local close report</p><h2>Business-date cash and sales evidence</h2><p>This report reads the authenticated local Bar authority for the selected outlet and business date. It does not settle card or mobile providers. A second authorized manager can approve the exact local snapshot; that approval is recorded evidence, not a cryptographic signature. Till cash-up and drawer decisions keep their own manager identities.</p></div>
      {summaryError && <HposNotice tone="error">{summaryError}</HposNotice>}
      {summaryBusy && <div className="hpos-service-loading"><RefreshCw className="is-spinning" size={20} /><span>Reading the local close report…</span></div>}
      {!summaryBusy && !closeReportIsCurrent && !summaryError && <p className="hpos-cashup-review-note">Load a business-date report to review the confirmed local snapshot. Local mode does not fall back to a cloud export.</p>}
      {closeReportIsCurrent && closeReport && <>
        <div className="hpos-cashup-review-values">
          <span>Business date<strong>{closeReport.business_date}</strong></span>
          <span>Gross item subtotal (saved price basis)<strong>{amount(closeReport.totals.gross_sales, currency)}</strong></span>
          <span>Net items after discounts<strong>{amount(closeReport.totals.net_item_subtotal, currency)}</strong></span>
          <span>Refunds &amp; corrections<strong>{amount(closeReport.totals.refunds_and_corrections, currency)}</strong></span>
          <span>Net total incl. tax &amp; tips<strong>{amount(closeReport.totals.net_tendered, currency)}</strong></span>
          <span>Customer price discounts<strong>{amount(closeReport.totals.discounts, currency)}</strong></span>
          <span>Tips<strong>{amount(closeReport.totals.tips, currency)}</strong></span>
          <span>Tax<strong>{amount(closeReport.totals.tax, currency)}</strong></span>
        </div>
        <p className="hpos-cashup-review-note">Report {closeReport.report_id} · outlet {settings?.outlet_name || closeReport.outlet_id} · local snapshot {closeReport.snapshot_watermark} · as of {closeReport.as_of} ({closeReport.business_timezone}). Save JSON exports this exact snapshot identity and evidence.</p>
        <p className="hpos-cashup-review-note">Canonical content SHA-256: {closeReport.content_sha256}</p>
        <p className="hpos-cashup-review-note">{closeReport.manager_approval_basis}</p>
        {closeReport.report_approval.status === 'manager_approved' ? <HposNotice><ShieldCheck size={17} />Manager approval recorded for report snapshot {closeReport.report_approval.snapshot_watermark} by {closeReport.report_approval.approved_by_staff_id} at {closeReport.report_approval.approved_at}. Approval committed at current watermark {closeReport.report_approval.commit_sequence}; the canonical content hash still matches. Approval operation {closeReport.report_approval.operation_id}. This is operator approval evidence, not a cryptographic signature.</HposNotice>
          : closeReport.report_approval.status === 'stale' ? <HposNotice tone="warning">A previous manager approval refers to snapshot {closeReport.report_approval.snapshot_watermark} with content hash {closeReport.report_approval.content_sha256}. It does not approve the current report snapshot.</HposNotice>
            : <HposNotice tone="warning">This exact report snapshot has no separate manager approval yet.</HposNotice>}
        {closeReport.report_approval.status === 'manager_approved' && !closeReportApprovalIsCurrent && <HposNotice tone="warning">This approval is missing required manual card/mobile comparison or acknowledgement evidence. The prior approval stays unchanged. {closeReportEvidenceCompletionAvailable ? 'Complete only the missing evidence below to append a separate independent manager approval.' : 'Refresh the report; if evidence is already present but inconsistent, ask the local administrator to reconcile it.'} Provider settlement remains unverified.</HposNotice>}
        {closeReport.report_approval.status === 'manager_approved' && closeReportEvidenceNeeds?.hasUneditableEvidence && <HposNotice tone="warning">Some required statement evidence is already present but does not match the current report. This correction action cannot edit recorded values; resolve the discrepancy with the local administrator.</HposNotice>}
        {reportApprovalError && <HposNotice tone="error">{reportApprovalError}</HposNotice>}
        {reportApprovalRecoveryError && <HposNotice tone="error">{reportApprovalRecoveryError} No new report approval can start until the saved-operation state is verified.</HposNotice>}
        {reportApprovalOtherPending && <HposNotice tone="warning"><strong>A saved report approval is unresolved.</strong> Operation {reportApprovalOtherPending} must be resolved with its original identity before another report decision. <HposButton onClick={retryOtherReportApproval} disabled={reportApprovalBusy}>{reportApprovalBusy ? 'Checking saved approval…' : 'Retry saved approval'}</HposButton></HposNotice>}
        {reportApprovalPendingId && <HposNotice tone="warning"><strong>This report approval has an uncertain result.</strong> Retry operation {reportApprovalPendingId}; the original snapshot identity is retained. Do not enter a second approval. <HposButton tone="primary" onClick={() => void recoverSavedReportApproval(reportApprovalPendingId, closeReport)} disabled={reportApprovalBusy}>{reportApprovalBusy ? 'Checking saved approval…' : 'Retry saved report approval'}</HposButton></HposNotice>}
        {closeReport.report_approval.status !== 'manager_approved' && !reportApprovalPendingId && !reportApprovalOtherPending
          && closeReport.report_state === 'manager_reviews_complete' && closeReport.manager_review_gaps.every((gap) => gap === EXTERNAL_SETTLEMENT_GAP)
          && !reportApprovalRecoveryError && <div className="hpos-cashup-review-actions" aria-label="Approve local close report">
            {closeReport.external_settlement.status === 'unverified_external' && <>
              <label className="hpos-cashup-review-note"><span>Operator-counted mobile-money statement net</span><input type="text" inputMode="decimal" autoComplete="off" maxLength={16} value={operatorCountedMobileMoney} onChange={(event) => setOperatorCountedMobileMoney(event.target.value.slice(0, 16))} disabled={reportApprovalBusy || summaryBusy} aria-describedby="close-report-mobile-money-count-help" /></label>
              <p id="close-report-mobile-money-count-help" className="hpos-cashup-review-note">Till expected signed net {amount(closeReport.external_settlement.expected_mobile_money, currency)} from {closeReport.external_settlement.mobile_money_tender_entry_count} local mobile-money tender entries, including recorded returns and voids. Enter the signed net shown on the provider statement for this business date (use a minus sign only when it shows a net outflow), from -999999999999.99 to 999999999999.99. This is manual operator evidence, not provider confirmation. A count is required whenever this report contains mobile-money tender entries, including a net-zero day.</p>
              {closeReportCardTenderCount(closeReport) > 0 && <>
                <label className="hpos-cashup-review-note"><span>Operator-counted card statement net</span><input type="text" inputMode="decimal" autoComplete="off" maxLength={16} value={operatorCountedCard} onChange={(event) => setOperatorCountedCard(event.target.value.slice(0, 16))} disabled={reportApprovalBusy || summaryBusy} aria-describedby="close-report-card-count-help" /></label>
                <p id="close-report-card-count-help" className="hpos-cashup-review-note">Till expected signed net {amount(closeReport.external_settlement.expected_card, currency)} from {closeReportCardTenderCount(closeReport)} local card tender entries, including recorded returns and voids. Enter the signed net shown on the card terminal statement for this business date, from -999999999999.99 to 999999999999.99. This is a manual comparison tied to this report approval; it does not confirm provider settlement. A count is required whenever card tender entries exist, including a net-zero day. This value is separate from Till cash-up counts.</p>
              </>}
              <label className="hpos-cashup-review-note"><input type="checkbox" checked={acknowledgeExternalUnverified} onChange={(event) => setAcknowledgeExternalUnverified(event.target.checked)} disabled={reportApprovalBusy || summaryBusy} /> I have read that card/mobile provider settlement is unverified. This approval covers the local report only.</label>
            </>}
            <label className="hpos-cashup-review-note"><span>Manager note (optional)</span><textarea rows="2" value={reportApprovalNote} onChange={(event) => setReportApprovalNote(event.target.value.slice(0, 500))} disabled={reportApprovalBusy || summaryBusy} maxLength={500} /></label>
            <label className="hpos-cashup-review-pin"><span><ShieldCheck size={17} /> Different authorized manager PIN</span><input type="password" inputMode="numeric" autoComplete="one-time-code" value={reportApprovalPin} onChange={(event) => setReportApprovalPin(event.target.value.replace(/\D/g, '').slice(0, 12))} disabled={reportApprovalBusy || summaryBusy} /><small>The signed-in operator and PIN approver must be different people.</small></label>
            <HposButton tone="primary" icon={ShieldCheck} onClick={() => void approveLocalCloseReport()} disabled={reportApprovalBusy || summaryBusy || !/^\d{4,12}$/.test(reportApprovalPin) || (closeReport.external_settlement.status === 'unverified_external' && !acknowledgeExternalUnverified) || (operatorCountedMobileMoney.trim() !== '' && !isSignedMoneyText(operatorCountedMobileMoney.trim())) || (closeReport.external_settlement.status === 'unverified_external' && closeReport.external_settlement.mobile_money_tender_entry_count > 0 && !operatorCountedMobileMoney.trim()) || (operatorCountedCard.trim() !== '' && !isSignedMoneyText(operatorCountedCard.trim())) || (closeReportCardTenderCount(closeReport) > 0 && !operatorCountedCard.trim())}>{reportApprovalBusy ? 'Approving exact snapshot…' : 'Approve this exact report snapshot'}</HposButton>
          </div>}
        {closeReportEvidenceCompletionAvailable && !reportApprovalPendingId && !reportApprovalOtherPending
          && !reportApprovalRecoveryError && <div className="hpos-cashup-review-actions" aria-label="Complete missing close report evidence">
            <h3>Complete missing statement evidence</h3>
            <p className="hpos-cashup-review-note">This adds a new immutable approval linked to the previous approval. A different authorized manager must approve it. Existing comparison amounts are carried forward unchanged and cannot be edited here. Manual statement comparison is not provider settlement confirmation.</p>
            {closeReportEvidenceNeeds.mobileHasValidCount && <p className="hpos-cashup-review-note">Recorded mobile-money statement net will be retained exactly: {amount(closeReport.report_approval.operator_counted_mobile_money, currency)}.</p>}
            {closeReportEvidenceNeeds.missingMobileCount && <>
              <label className="hpos-cashup-review-note"><span>Missing operator-counted mobile-money statement net</span><input type="text" inputMode="decimal" autoComplete="off" maxLength={16} value={operatorCountedMobileMoney} onChange={(event) => setOperatorCountedMobileMoney(event.target.value.slice(0, 16))} disabled={reportApprovalBusy || summaryBusy} aria-describedby="close-report-completion-mobile-help" /></label>
              <p id="close-report-completion-mobile-help" className="hpos-cashup-review-note">Till expected signed net {amount(closeReport.external_settlement.expected_mobile_money, currency)} from {closeReport.external_settlement.mobile_money_tender_entry_count} local entries. Enter the signed net on the provider statement for this business date. This is manual evidence only.</p>
            </>}
            {closeReportEvidenceNeeds.cardHasValidCount && <p className="hpos-cashup-review-note">Recorded card statement net will be retained exactly: {amount(closeReport.report_approval.operator_counted_card, currency)}.</p>}
            {closeReportEvidenceNeeds.missingCardCount && <>
              <label className="hpos-cashup-review-note"><span>Missing operator-counted card statement net</span><input type="text" inputMode="decimal" autoComplete="off" maxLength={16} value={operatorCountedCard} onChange={(event) => setOperatorCountedCard(event.target.value.slice(0, 16))} disabled={reportApprovalBusy || summaryBusy} aria-describedby="close-report-completion-card-help" /></label>
              <p id="close-report-completion-card-help" className="hpos-cashup-review-note">Till expected signed net {amount(closeReport.external_settlement.expected_card, currency)} from {closeReportCardTenderCount(closeReport)} local entries. Enter the signed net on the card terminal statement for this business date. This is a manual comparison, not provider confirmation.</p>
            </>}
            {closeReportEvidenceNeeds.missingAcknowledgement
              ? <label className="hpos-cashup-review-note"><input type="checkbox" checked={acknowledgeExternalUnverified} onChange={(event) => setAcknowledgeExternalUnverified(event.target.checked)} disabled={reportApprovalBusy || summaryBusy} /> I have read that card/mobile provider settlement is unverified. This approval covers local report evidence only.</label>
              : <p className="hpos-cashup-review-note">The previous approval’s external-settlement-unverified acknowledgement will be retained.</p>}
            <label className="hpos-cashup-review-note"><span>Completion note (optional)</span><textarea rows="2" value={reportApprovalNote} onChange={(event) => setReportApprovalNote(event.target.value.slice(0, 500))} disabled={reportApprovalBusy || summaryBusy} maxLength={500} /></label>
            <label className="hpos-cashup-review-pin"><span><ShieldCheck size={17} /> Different authorized manager PIN</span><input type="password" inputMode="numeric" autoComplete="one-time-code" value={reportApprovalPin} onChange={(event) => setReportApprovalPin(event.target.value.replace(/\D/g, '').slice(0, 12))} disabled={reportApprovalBusy || summaryBusy} /><small>The signed-in operator and PIN approver must be different people.</small></label>
            <HposButton tone="primary" icon={ShieldCheck} onClick={() => void approveLocalCloseReport({ completeMissingEvidence: true })} disabled={reportApprovalBusy || summaryBusy || !/^\d{4,12}$/.test(reportApprovalPin) || (closeReportEvidenceNeeds.missingAcknowledgement && !acknowledgeExternalUnverified) || (closeReportEvidenceNeeds.missingMobileCount && !isSignedMoneyText(operatorCountedMobileMoney.trim())) || (closeReportEvidenceNeeds.missingCardCount && !isSignedMoneyText(operatorCountedCard.trim()))}>{reportApprovalBusy ? 'Recording supplemental approval…' : 'Complete missing evidence and approve'}</HposButton>
          </div>}
        {closeReport.report_state === 'no_close_evidence'
          ? <HposNotice>No sales, cash-ups or drawer periods are recorded for this business date in the verified local snapshot.</HposNotice>
          : closeReport.report_state === 'manager_reviews_complete'
            ? <HposNotice><CheckCircle2 size={17} />Recorded Till and drawer review checks are complete for this snapshot. External settlement status is shown separately.</HposNotice>
            : <HposNotice tone="warning">This snapshot has unresolved close or review items. Check the evidence and gaps below before treating the date as closed.</HposNotice>}
        {closeReport.manager_review_gaps.map((gap) => <HposNotice key={gap} tone="warning">{closeReportGapLabels[gap] || `Unresolved close evidence: ${gap}`}</HposNotice>)}
        <div className="hpos-cashup-review-actions">
          <HposButton icon={Download} onClick={saveLocalCloseReport} disabled={!closeReportIsCurrent || !closeReportApprovalIsCurrent}>{closeReportApprovalIsCurrent ? 'Save approved report JSON' : closeReport.report_approval.status === 'manager_approved' ? 'Refresh approval evidence before export' : 'Approve this snapshot before export'}</HposButton>
          <span className="hpos-cashup-review-note">Export is available only after a manager approves this exact business, outlet, date, watermark and content hash. The JSON is not a cryptographic signature, provider settlement, statutory filing or signed PDF.</span>
        </div>
        <details><summary>Payment evidence ({closeReport.tenders.length} tender methods)</summary>
        <p className="hpos-cashup-review-note">Totals below come from local tender entries. Expand Sales, refunds and journal links to trace each receipt’s tender split, operation and journal record.</p>
        {closeReport.tenders.length === 0 ? <p className="hpos-cashup-review-note">No tender rows were recorded for this business date.</p> : <div className="hpos-cashup-review-values">{closeReport.tenders.map((tender) => <span key={tender.method}>{String(tender.method).replaceAll('_', ' ')}<strong>{amount(tender.amount, currency)} · {tender.entry_count} entries</strong></span>)}</div>}
        {closeReport.external_settlement.status === 'unverified_external'
          ? <HposNotice tone="warning">Provider settlement is unverified for {closeReport.external_settlement.external_tender_entry_count} card or mobile-money tender entries. Card: Till expected {amount(closeReport.external_settlement.expected_card, currency)}, prior Till cash-up card count {closeReport.external_settlement.operator_counted_card == null ? 'unavailable' : amount(closeReport.external_settlement.operator_counted_card, currency)} (not a statement comparison). Mobile money: Till expected {amount(closeReport.external_settlement.expected_mobile_money, currency)}, operator-counted {closeReport.report_approval.mobile_money_count_evidence_status === 'manager_approved_operator_count' ? amount(closeReport.report_approval.operator_counted_mobile_money, currency) : 'unavailable'}, difference {closeReport.report_approval.mobile_money_count_evidence_status === 'manager_approved_operator_count' ? amount(closeReport.report_approval.mobile_money_difference, currency) : 'unavailable'}. {closeReport.report_approval.mobile_money_count_evidence_status === 'stale_approval' ? 'A count from an earlier report snapshot is stale and is not shown as current.' : closeReport.report_approval.mobile_money_count_evidence_status === 'not_recorded' ? 'No operator-counted mobile-money amount is recorded for this report.' : ''} Operator-entered comparisons remain manual evidence. Provider acknowledgement is unavailable. {closeReport.external_settlement.note}</HposNotice>
          : <p className="hpos-cashup-review-note">No card or mobile-money tenders were recorded for this business date; provider settlement is not applicable.</p>}
        {closeReportCardTenderCount(closeReport) > 0 && <p className="hpos-cashup-review-note">Card statement comparison for this exact report: Till expected {amount(closeReport.external_settlement.expected_card, currency)}; manual statement net {closeReport.report_approval.card_count_evidence_status === 'manager_approved_operator_count' ? amount(closeReport.report_approval.operator_counted_card, currency) : 'unavailable'}; difference {closeReport.report_approval.card_count_evidence_status === 'manager_approved_operator_count' ? amount(closeReport.report_approval.card_difference, currency) : 'unavailable'}. {closeReport.report_approval.card_count_evidence_status === 'stale_approval' ? 'The prior comparison belongs to a stale report snapshot.' : closeReport.report_approval.card_count_evidence_status === 'not_recorded' ? 'No statement comparison has been recorded on this report approval.' : ''} This is manual operator evidence, not provider confirmation; provider acknowledgement remains unavailable.</p>}
        </details>
        <details><summary>Drawer periods and handovers ({closeReport.drawer_periods.length})</summary>
        {closeReport.drawer_periods.length === 0 ? <p className="hpos-cashup-review-note">No shared drawer periods were recorded for this business date.</p> : <div className="hpos-cashup-review-list">{closeReport.drawer_periods.map((period) => <article key={period.period_id}><header><div><strong>Drawer period · {period.status}</strong><span>{period.opened_at} · opened by {period.opened_by_name || period.opened_by || 'unknown staff'}</span></div><span>{period.independent_review ? `Reviewed by ${period.reviewer_name || period.reviewed_by} at ${period.reviewed_at}` : 'Independent review pending'}</span></header><div className="hpos-cashup-review-values"><span>Opening float<strong>{amount(period.opening_float, currency)}</strong></span><span>Expected cash<strong>{period.expected_cash == null ? 'Unavailable' : amount(period.expected_cash, currency)}</strong></span><span>Counted cash<strong>{period.counted_cash == null ? 'Unavailable' : amount(period.counted_cash, currency)}</strong></span><span>Variance<strong>{period.variance == null ? 'Unavailable' : amount(period.variance, currency)}</strong></span><span>Handover / count records<strong>{Array.isArray(period.counts) ? period.counts.length : 'Unavailable'}</strong></span></div>{Array.isArray(period.counts) && period.counts.map((count) => <p className="hpos-cashup-review-note" key={count.id}>{count.count_type} count · {amount(count.counted_cash, currency)} · operator {count.operator_staff_id} · operation {count.operation_id}</p>)}{Array.isArray(period.drawer_movements) && period.drawer_movements.map((movement) => <p className="hpos-cashup-review-note" key={movement.id}>{movement.movement_type} · {amount(movement.amount, currency)} · operation {movement.operation_id} · journal {movement.journal_entries.length ? movement.journal_entries.map((entry) => entry.journal_entry_id).join(', ') : 'not linked'}</p>)}</article>)}</div>}
        </details>
        <details><summary>Till cash-ups ({closeReport.cashups.length})</summary>
        {closeReport.cashups.length === 0 ? <p className="hpos-cashup-review-note">No Till cash-ups were recorded for this business date.</p> : <div className="hpos-cashup-review-list">{closeReport.cashups.map((cashup) => <article key={cashup.cashup_id}><header><div><strong>{cashup.staff_name || 'Till operator'} · {cashup.status}</strong><span>Shift {cashup.shift_id} · submitted {cashup.submitted_at}</span></div><span>{cashup.independent_review ? `Reviewed by ${cashup.reviewer_name || cashup.reviewed_by} at ${cashup.reviewed_at}` : 'Review pending'}</span></header><div className="hpos-cashup-review-values"><span>Expected cash<strong>{amount(cashup.expected_cash, currency)}</strong></span><span>Counted cash<strong>{amount(cashup.counted_cash, currency)}</strong></span><span>Variance<strong>{amount(cashup.variance, currency)}</strong></span><span>Counted card<strong>{cashup.counted_card == null ? 'Unavailable' : amount(cashup.counted_card, currency)}</strong></span></div><p className="hpos-cashup-review-note">Submit operation {cashup.operation_id} · review operation {cashup.review_operation_id || 'not recorded'}</p>{cashup.decision_reason && <p className="hpos-cashup-review-note">Review note: {cashup.decision_reason}</p>}</article>)}</div>}
        </details>
        <details><summary>Sales, refunds and journal links ({closeReport.sales.length})</summary>
        {closeReport.sales.length === 0 ? <p className="hpos-cashup-review-note">No sale or refund records were recorded for this business date.</p> : <div className="hpos-cashup-review-list">{closeReport.sales.map((sale) => <article key={sale.sale_id}>
          <header><div><strong>{sale.receipt_series}-{sale.receipt_number} · {sale.status}</strong><span>{sale.activity_at} · {sale.staff_name || sale.staff_id}</span></div><span>{amount(sale.total, currency)}</span></header>
          <p className="hpos-cashup-review-note">Customer-price discount {amount(sale.discount, currency)} · tip {amount(sale.tip, currency)} · operation {sale.operation_id}</p>
          <p className="hpos-cashup-review-note">Tender split: {sale.tenders.length ? sale.tenders.map((tender) => `Tender ${tender.tender_id} · ${String(tender.method).replaceAll('_', ' ')} ${amount(tender.amount, currency)} · operation ${tender.operation_id}${tender.drawer_period_id ? ` · drawer period ${tender.drawer_period_id}` : ''}`).join(' · ') : 'No linked tender entries'}</p>
          <p className="hpos-cashup-review-note">Sale journal: {sale.journal_entries.length ? sale.journal_entries.map((entry) => `${entry.source_type} ${entry.journal_entry_id} (${entry.entry_date}) · operation ${entry.operation_id}`).join(' · ') : 'No linked sale journal entry'}</p>
          {sale.comp && <div className="hpos-cashup-review-note" aria-label="Complimentary sale evidence">
            <strong>Complimentary item · {sale.comp.quantity} × {sale.comp.name}</strong>
            <p>Reason: {sale.comp.reason} · menu value discounted: {amount(sale.comp.menu_value_discount, currency)} · tax removed: yes</p>
            <p>Approved by {sale.comp.approved_by_name} ({sale.comp.approved_by_staff_id}) · sale {sale.sale_id} · operation {sale.comp.operation_id}</p>
            <p>{sale.comp.stock_cost_basis === 'frozen_stock_movements'
              ? `Inventory carrying cost: ${sale.comp.stock_cost_complete ? amount(sale.comp.stock_cost, currency) : 'unavailable; review the movement evidence'}`
              : sale.comp.stock_cost_basis === 'frozen_recipe_snapshot'
                ? `Recipe cost estimate: ${sale.comp.stock_cost_complete ? amount(sale.comp.stock_cost, currency) : 'unavailable'}; this does not verify inventory carrying value`
                : 'Inventory carrying cost is unavailable; stock-cost evidence needs manager review'} · basis: {sale.comp.stock_cost_basis.replaceAll('_', ' ')}</p>
            {sale.comp.stock_cost_posting.status === 'posted'
              ? sale.comp.stock_cost_posting.journal_entries.map((entry) => <p key={entry.journal_entry_id}>Stock cost posted to COGS: {amount(entry.amount, currency)} · debit {entry.debit_account_code} · credit inventory {entry.credit_account_code} · journal {entry.journal_entry_id} · operation {entry.operation_id}</p>)
              : <p>Stock-cost ledger posting: {sale.comp.stock_cost_posting.status === 'not_posted' ? 'not posted' : 'could not be verified'} — {sale.comp.stock_cost_posting.reason}{sale.comp.stock_cost_posting.status === 'not_posted' ? ` Sale ${sale.sale_id} can be posted from the original General Ledger after both comp-cost mappings are saved. Refresh and approve the new report snapshot afterward.` : ''}</p>}
            {sale.comp.stock_movements.map((movement) => <p key={movement.stock_movement_id}>Stock movement {movement.stock_movement_id} · quantity {movement.quantity_delta} · frozen unit cost {movement.unit_cost === null ? 'unavailable' : `${currency} ${movement.unit_cost} per stock unit`} · {movement.reason}{movement.lot_events.length ? ` · lots ${movement.lot_events.map((event) => `${event.lot_id} ${event.event_kind} ${event.quantity_delta}`).join(', ')}` : ' · no linked lot events'}</p>)}
          </div>}
          {sale.original_sale_id && <p className="hpos-cashup-review-note">Correction of sale {sale.original_sale_id}{sale.note ? ` · ${sale.note}` : ''}</p>}
        </article>)}</div>}
        </details>
        <details><summary>Open tabs now ({closeReport.currently_open_tabs.length})</summary>
        <p className="hpos-cashup-review-note">Open tabs below are the currently open tabs returned at this snapshot time, not a historical count at the end of the selected date.</p>
        {closeReport.currently_open_tabs.length === 0 ? <p className="hpos-cashup-review-note">No tabs are currently open in this outlet.</p> : <div className="hpos-cashup-review-list">{closeReport.currently_open_tabs.map((tab) => <article key={tab.tab_id}><header><div><strong>{tab.table_label || `Tab ${tab.tab_id}`}</strong><span>Opened {tab.opened_at} · {tab.owner_name || tab.owner_staff_id}</span></div><span>{amount(tab.open_balance, currency)} open</span></header><p className="hpos-cashup-review-note">Tab operation {tab.operation_id}</p></article>)}</div>}
        </details>
        <details><summary>Cash movements and journal provenance ({closeReport.cash_movements.length})</summary>
        {closeReport.cash_movements.length === 0 ? <p className="hpos-cashup-review-note">No cash movements were recorded for this business date.</p> : <div className="hpos-cashup-review-list">{closeReport.cash_movements.map((movement) => <article key={movement.movement_id}><header><div><strong>{movement.type} · {amount(movement.amount, currency)}</strong><span>{movement.created_at} · shift {movement.shift_id}</span></div><span>{movement.journal_entries.length} journal links</span></header><p className="hpos-cashup-review-note">{movement.reason} · operation {movement.operation_id} · drawer period {movement.drawer_period_id || 'unattributed'}</p><p className="hpos-cashup-review-note">Journal: {movement.journal_entries.length ? movement.journal_entries.map((entry) => `${entry.source_type} ${entry.journal_entry_id} (${entry.entry_date})`).join(' · ') : 'No linked journal entry'}</p></article>)}</div>}
        </details>
      </>}
    </section>}
    {canCloseCashup && localAuthority && !cashModelsVerified && <HposNotice tone="warning">This outlet’s cash handling could not be confirmed. Refresh the local service before relying on an “all clear” or submitting cash decisions.</HposNotice>}
    {notice && <HposNotice><CheckCircle2 size={17} />{notice}</HposNotice>}
    {localAuthority && savedReviewOperations.length > 0 && <section className="hpos-cashup-review" aria-label="Saved cash-up reviews">
      <h2>Recover the saved cash-up review</h2>
      <p>This till saved a review whose outcome still needs confirmation. Retry its original operation before recording another decision.</p>
      {savedReviewOperations.map((operation) => <div key={operation.operation_id} className="hpos-cashup-review-actions">
        <span>{operation.operation_id}</span>
        <HposButton onClick={() => recoverReview(operation.operation_id)} disabled={busy}>Retry saved review</HposButton>
      </div>)}
    </section>}
    {openTabsCount != null && openTabsCount > 0 && (
      <HposNotice tone="warning">
        {openTabsCount} open tab{openTabsCount === 1 ? ' is' : 's are'} still unsettled. Settle or resume
        them before closing — unpaid tabs do not appear in cash-up totals.{' '}
        <HposButton onClick={() => { window.location.hash = '/hpos/checks' }}>Review open tabs</HposButton>
      </HposNotice>
    )}
    {canCloseCashup && !loading && !reviewUnavailable && (
      <section className="hpos-cashup-review" aria-label="Money reviews summary">
        <div><p className="hpos-eyebrow">Money reviews</p><h2>{(() => {
          const personal = showPersonal ? pendingCashups.length : 0
          const olderSubmitted = olderDrawers.filter((row) => row.status === 'submitted').length
          const drawers = (drawerReviewCounts.loaded ? drawerReviewCounts.awaiting : 0) + olderSubmitted
          if (!drawerReviewCounts.loaded) return 'Checking reviews…'
          if (localAuthority && !cashModelsVerified) return 'Outlet cash handling unavailable'
          if (!showPersonal && showDrawer) return drawers > 0 ? `Drawer: ${drawers} waiting` : 'All clear — nothing waiting'
          if (!showDrawer && showPersonal) return personal > 0 ? `Personal: ${personal} waiting` : 'All clear — nothing waiting'
          const total = personal + drawers
          if (total === 0) return 'All clear — nothing waiting'
          return `${total} waiting (${personal} personal · ${drawers} drawer)`
        })()}</h2><p>{allSharedVenue ? 'This venue counts one shared drawer — reviews live under Drawer close.' : 'Personal cash-ups and shared drawers stay separate below — counts never mix money, they only say where to look.'}</p></div>
        <div className="hpos-cashup-review-actions">
          {showPersonal && <HposButton onClick={() => scrollToSection(personalSectionRef)}>Go to personal</HposButton>}
          {showDrawer && <HposButton onClick={() => scrollToSection(drawerSectionRef)}>Go to drawer</HposButton>}
        </div>
      </section>
    )}
    {canCloseCashup && showPersonal && (<><div ref={personalSectionRef} id="money-reviews-personal" />
    {olderPersonal && !loading && !reviewUnavailable && <HposNotice>Older personal cash-ups from before this venue switched still need a decision below.</HposNotice>}
    {loading ? <div className="hpos-service-loading"><RefreshCw className="is-spinning" size={22} /><span>Loading submitted cash-ups…</span></div> : reviewUnavailable ? <section data-testid="cashup-review-unavailable" className="hpos-service-cash-open"><WalletCards size={28} /><p className="hpos-eyebrow">Review unavailable</p><h2>Cash-up review is not verified</h2><p>{reviewUnavailable} No empty-queue conclusion is being shown. Refresh after the server connection is restored.</p><HposButton icon={RefreshCw} onClick={refresh} disabled={loading}>Refresh review</HposButton></section> : pendingCashups.length === 0 ? <section className="hpos-service-cash-open"><WalletCards size={28} /><p className="hpos-eyebrow">No pending handovers</p><h2>Cash-up review is clear</h2><p>No operator cash-ups are waiting for a manager decision. Completed reviews remain in the authoritative audit history.</p>{drawerOutlets.length > 0 && <p className="hpos-cashup-review-note">Clock-outs without Till sales create no cash-up — nothing to review here. Shared drawer reviews live below in Drawer close.</p>}</section> : <section className="hpos-cashup-review"><div><p className="hpos-eyebrow">Supervisor review</p><h2>{olderPersonal ? `${pendingCashups.length} older personal cash-up${pendingCashups.length === 1 ? '' : 's'} still needs a decision` : `${pendingCashups.length} cash-up${pendingCashups.length === 1 ? '' : 's'} awaiting a decision`}</h2><p>Expected cash and variance are calculated by the server from posted tenders, returns and the configured tip policy.</p></div>{provisionalReview && <HposNotice tone="warning">You are offline. These are this device's submitted cash-ups only — the server may hold more. Reviews here are saved on this device and queued, and become final when sync confirms them.</HposNotice>}<div className="hpos-cashup-review-list">{pendingCashups.map((submission) => { const variance = submissionVariance(submission); const deciding = reviewDraft?.submission?.id === submission.id; return <article key={submission.id}><header><div><strong>{submission.cashier_name || 'Till operator'}</strong><span>{submission.outlet_name || 'Service outlet'} · {submission.submitted_at ? new Date(submission.submitted_at).toLocaleString('en-GB') : 'Submitted time unavailable'}</span></div><span className={variance !== null && Math.abs(variance) < 0.01 ? 'is-balanced' : 'is-variance'}>{variance === null ? 'Variance unavailable' : Math.abs(variance) < 0.01 ? 'Balanced' : `${variance > 0 ? 'Over' : 'Short'} ${amount(Math.abs(variance), currency)}`}</span></header>{submission.notes && <p className="hpos-cashup-review-note">Operator note: {submission.notes}</p>}<div className="hpos-cashup-review-values"><span>Expected cash<strong>{amount(submission.expected_cash_drawer, currency)}</strong></span><span>Counted cash<strong>{amount(submission.counted_by_method?.cash, currency)}</strong></span>{Number(submission.cash_tips_retained || 0) > 0 && <span>Cash tips retained<strong>{amount(submission.cash_tips_retained, currency)}</strong></span>}</div><HposCashupProofs submissionId={submission.id} canUpload={submission.status === 'submitted' && !localAuthority} localAuthority={localAuthority} />{!deciding ? (<footer><HposButton icon={XCircle} onClick={() => beginReview(submission, 'reject')} disabled={busy}>Return for correction</HposButton><HposButton tone="primary" icon={CheckCircle2} onClick={() => beginReview(submission, 'approve')} disabled={busy || !cashupApprovalAllowed(submission)}>Approve & close shift</HposButton>{!busy && !cashupApprovalAllowed(submission) && <span className="hpos-cashup-review-note">Approval needs expected and counted cash — return for correction.</span>}</footer>) : (<><label className="hpos-my-cashup-notes"><span>{reviewDraft.decision === 'reject' ? 'Correction note (required)' : 'Approval note (optional)'}</span><textarea rows="3" value={reviewNotes} onChange={(event) => setReviewNotes(event.target.value)} disabled={busy || (localAuthority && reviewAttempted)} /></label><label className="hpos-cashup-review-pin"><span><ShieldCheck size={17} /> Manager PIN</span><input type="password" inputMode="numeric" value={managerPin} onFocus={revealReviewActions} onChange={(event) => setManagerPin(event.target.value.replace(/\D/g, '').slice(0, 12))} disabled={busy} /></label>{!reviewEvidence?.complete && !provisionalReview && <p className="hpos-cashup-review-note">Approval is blocked because expected and counted cash are unavailable. Return this cash-up for correction after the authoritative values are restored.</p>}{!reviewEvidence?.complete && provisionalReview && <p className="hpos-cashup-review-note">Server totals are unavailable offline. Approving accepts the counted cash of {amount(reviewDraft.submission.counted_by_method?.cash, currency)} without them — the decision is queued and becomes final at sync.</p>}<footer className="hpos-cashup-review-actions"><HposButton onClick={() => setReviewDraft(null)} disabled={busy || (localAuthority && reviewAttempted)}>Cancel</HposButton><HposButton tone="primary" icon={reviewDraft.decision === 'reject' ? XCircle : CheckCircle2} onClick={review} disabled={busy || (reviewDraft.decision === 'approve' && !reviewEvidence?.complete && !provisionalReview)}>{busy ? 'Saving…' : localAuthority && reviewAttempted ? 'Retry same review' : reviewDraft.decision === 'reject' ? 'Return for correction' : 'Approve & close shift'}</HposButton></footer></>)}</article> })}</div></section>}</>)}
    {canCloseCashup && showDrawer && (<><div ref={drawerSectionRef} id="money-reviews-drawer" />
    {drawerOutlets.length > 0 && (
      <section className="hpos-cashup-review" aria-label="Shared drawer close">
        <div><p className="hpos-eyebrow">Shared drawer</p><h2>Drawer close</h2><p>One blind count per shared drawer. This is separate from personal Till cash-ups.</p></div>
        {drawerOutlets.length === 1 ? (
          <p className="hpos-cashup-review-note">Shared outlet: {drawerOutlets[0]?.name || 'Service outlet'}</p>
        ) : (
          <label className="hpos-my-shift-outlet"><span>Shared outlet</span><select value={drawerOutletId} onChange={(event) => setDrawerOutletId(event.target.value)}>{drawerOutlets.map((outlet) => <option key={outlet.id} value={outlet.id}>{outlet.name}</option>)}</select></label>
        )}
        {drawerOutletId && <HposDrawerClose outletId={drawerOutletId} />}
      </section>
    )}
      {!localAuthority && olderDrawers.map((row) => (
      <section key={row.outletId} className="hpos-cashup-review" aria-label="Older drawer review">
        <div><p className="hpos-eyebrow">Older drawer review</p><h2>{row.outletName}</h2><p>This outlet now counts separate pouches, but a drawer count from before the switch still needs a decision.</p></div>
        <HposDrawerClose outletId={row.outletId} />
      </section>
    ))}</>)}
    {canCloseCashup && <section className="hpos-cashup-review" aria-label="Outlet setup moved">
      <div><p className="hpos-eyebrow">Outlet setup</p><h2>How this outlet counts cash</h2><p>Outlet setup now lives in Settings → Outlets. Switching still needs an admin and zero open Till shifts, drawer periods or reviews.</p></div>
      <HposButton onClick={() => { window.location.hash = '/settings?tab=outlets' }}>Open Outlet setup in Settings</HposButton>
    </section>}
  </div>
}
