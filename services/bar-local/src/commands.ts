import { createHmac } from 'node:crypto'
import {
  approvalPayloadHash,
  BAR_LOCAL_ERROR_CODES,
  BarLocalError,
  COMMANDS,
  object,
  operationPayloadHash,
  validateCommandOutcome,
  validateEnvelope
} from '@tsa-bonno/bar-contracts'
import type { CommandOutcome, Payload } from '@tsa-bonno/bar-contracts'
import type { Pool, PoolClient } from './pg.js'
import { callFunction } from './db.js'
import type { FunctionArgument, JsonRecord } from './db.js'
import type { ServiceConfig } from './config.js'
import { hashPin, verifyPinAsync } from './pin.js'

export const COMMAND_FUNCTIONS: Readonly<Record<string, string>> = Object.freeze({
  'sale.commit': 'bar_local.cmd_sale_commit',
  'sale.comp': 'bar_local.cmd_sale_comp',
  'terminal.reconcile_no_charge': 'bar_local.cmd_terminal_reconcile_no_charge',
  'terminal.intent_record': 'bar_local.cmd_terminal_intent_record',
  'sale.return': 'bar_local.cmd_sale_return',
  'sale.void': 'bar_local.cmd_sale_void',
  'sale.correct_after_close': 'bar_local.cmd_sale_correct_after_close',
  'tab.open': 'bar_local.cmd_tab_open',
  'tab.add': 'bar_local.cmd_tab_add',
  'tab.settle': 'bar_local.cmd_tab_settle',
  'tab.transfer': 'bar_local.cmd_tab_transfer',
  'tab.split': 'bar_local.cmd_tab_split',
  'tab.merge': 'bar_local.cmd_tab_merge',
  'shift.open': 'bar_local.cmd_shift_open',
  'shift.close': 'bar_local.cmd_shift_close',
  'drawer.movement': 'bar_local.cmd_drawer_movement',
  'cashup.submit': 'bar_local.cmd_cashup_submit',
  'cashup.proof.attach': 'bar_local.cmd_cashup_proof_attach',
  'cashup.handover': 'bar_local.cmd_cashup_handover',
  'cashup.delegated_handover': 'bar_local.cmd_cashup_delegated_handover',
  'cashup.review': 'bar_local.cmd_cashup_review',
  'cashup.reopen': 'bar_local.cmd_cashup_reopen',
  'reports.close.approve': 'bar_local.cmd_close_report_approve',
  'stock.receive': 'bar_local.cmd_stock_receive',
  'stock.adjust': 'bar_local.cmd_stock_adjust',
  'stock.stocktake': 'bar_local.cmd_stock_stocktake',
  'stock.batch.record': 'bar_local.cmd_stock_batch_record',
  'stock.count.apply': 'bar_local.cmd_stock_count_apply',
  'stock.waste': 'bar_local.cmd_stock_waste',
  'stock.lot.waste': 'bar_local.cmd_stock_lot_waste',
  'stock.liquor_count': 'bar_local.cmd_stock_liquor_count',
  'stock.unit_conversion.update': 'bar_local.cmd_stock_unit_conversion_update',
  'stock.case.receive': 'bar_local.cmd_stock_case_receive',
  'stock.lot.release': 'bar_local.cmd_stock_lot_release',
  'stock.transfer': 'bar_local.cmd_stock_transfer',
  'supplier.upsert': 'bar_local.cmd_supplier_upsert',
  'supplier_item.set': 'bar_local.cmd_supplier_item_set',
  'purchase_order.create': 'bar_local.cmd_purchase_order_create',
  'purchase_order.cancel': 'bar_local.cmd_purchase_order_cancel',
  'purchase_order.receive': 'bar_local.cmd_purchase_order_receive',
  'customer.create': 'bar_local.cmd_customer_create',
  'customer.profile.update': 'bar_local.cmd_customer_profile_update',
  'customer.credit.payment': 'bar_local.cmd_credit_payment',
  'voucher.issue': 'bar_local.cmd_voucher_issue',
  'catalogue.upsert': 'bar_local.cmd_catalogue_upsert',
  'catalogue.bar_product.save': 'bar_local.cmd_catalogue_bar_product_save',
  'catalogue.price.batch': 'bar_local.cmd_catalogue_price_batch',
  'catalogue.price.reverse': 'bar_local.cmd_catalogue_price_reverse',
  'catalogue.stock_item.save': 'bar_local.cmd_catalogue_stock_item_save',
  'catalogue.availability.set': 'bar_local.cmd_catalogue_availability_set',
  'expense.create': 'bar_local.cmd_expense_create',
  'briefing.publish': 'bar_local.cmd_briefing_publish',
  'accounting.expense.recurring': 'bar_local.cmd_accounting_expense_recurring',
  'expense.void': 'bar_local.cmd_expense_void',
  'accounting.account.upsert': 'bar_local.cmd_accounting_account_upsert',
  'control.checklist.start': 'bar_local.cmd_control_checklist_start',
  'control.checklist.item.set': 'bar_local.cmd_control_checklist_item_set',
  'control.incident.log': 'bar_local.cmd_control_incident_log',
  'control.incident.resolve': 'bar_local.cmd_control_incident_resolve',
  'workforce.shift.schedule': 'bar_local.cmd_workforce_shift_schedule',
  'workforce.shift.cancel': 'bar_local.cmd_workforce_shift_cancel',
  'workforce.clock.in': 'bar_local.cmd_workforce_clock_in',
  'workforce.clock.out': 'bar_local.cmd_workforce_clock_out',
  'workforce.attendance.self.clock.in': 'bar_local.cmd_workforce_attendance_self_clock_in',
  'workforce.attendance.self.clock.out': 'bar_local.cmd_workforce_attendance_self_clock_out',
  'workforce.attendance.repair_clock_out': 'bar_local.cmd_workforce_attendance_repair_clock_out',
  'staff.create': 'bar_local.cmd_staff_create',
  'staff.status': 'bar_local.cmd_staff_status',
  'staff.update': 'bar_local.cmd_staff_update',
  'staff.pin.change_own': 'bar_local.cmd_staff_pin_change_own',
  'settings.update': 'bar_local.cmd_settings_update',
  'settings.trading_calendar.set': 'bar_local.cmd_trading_calendar_set',
  'outlet.cash_model.update': 'bar_local.cmd_outlet_cash_model_update',
  'business.profile.update': 'bar_local.cmd_business_profile_update',
  'accounting.manual.submit':'bar_local.cmd_manual_journal_action',
  'accounting.manual.approve':'bar_local.cmd_manual_journal_action',
  'accounting.manual.post':'bar_local.cmd_manual_journal_action',
  'accounting.journal.post': 'bar_local.cmd_journal_post',
  'accounting.period_close.prepare': 'bar_local.cmd_period_close_parity',
  'accounting.period_close.close': 'bar_local.cmd_period_close_parity',
  'accounting.period_close.reopen': 'bar_local.cmd_period_close_parity',
  'catalogue.modifier_group.upsert': 'bar_local.cmd_catalogue_modifier_group_upsert',
  'catalogue.modifier_option.upsert': 'bar_local.cmd_catalogue_modifier_option_upsert',
  'catalogue.product_modifier.set': 'bar_local.cmd_catalogue_product_modifier_set',
  'catalogue.recipe.set': 'bar_local.cmd_catalogue_recipe_set',
  'promotion.upsert': 'bar_local.cmd_promotion_upsert',
  'loyalty.program.upsert': 'bar_local.cmd_loyalty_program_upsert',
  'loyalty.account.enrol': 'bar_local.cmd_loyalty_account_enrol',
  'loyalty.points.earn': 'bar_local.cmd_loyalty_points_earn',
  'loyalty.points.redeem': 'bar_local.cmd_loyalty_points_redeem',
  'loyalty.points.adjust': 'bar_local.cmd_loyalty_points_adjust',
  'workforce.tip.allocate': 'bar_local.cmd_workforce_tip_allocate',
  'workforce.tip.payout': 'bar_local.cmd_workforce_tip_payout',
  'workforce.tip.payout.reverse': 'bar_local.cmd_workforce_tip_payout_reverse',
  'support.report.create': 'bar_local.cmd_support_report_create',
  'export.bundle.create': 'bar_local.cmd_export_bundle_create',
  'accounting.ap.invoice.upsert': 'bar_local.cmd_ap_invoice_upsert',
  'accounting.ap.invoice.approve': 'bar_local.cmd_ap_invoice_approve',
  'accounting.ap.payment.post': 'bar_local.cmd_ap_payment_post',
  'accounting.ap.payment.reverse': 'bar_local.cmd_ap_payment_reverse',
  'accounting.bank_account.upsert': 'bar_local.cmd_bank_account_upsert',
  'accounting.bank_statement.import': 'bar_local.cmd_bank_statement_import',
  'accounting.bank.reconcile': 'bar_local.cmd_bank_reconcile',
  'accounting.tax_code.upsert': 'bar_local.cmd_tax_code_upsert',
  'accounting.tax_return.prepare': 'bar_local.cmd_tax_return_prepare',
  'accounting.tax_return.record_filing': 'bar_local.cmd_tax_return_record_filing',
  'accounting.payroll_run.create': 'bar_local.cmd_payroll_run_create',
  'accounting.payroll_run.prepare': 'bar_local.cmd_payroll_run_prepare',
  'accounting.payroll_run.finalise': 'bar_local.cmd_payroll_run_finalise',
  'accounting.payroll.terms.upsert': 'bar_local.cmd_accounting_payroll_parity',
  'accounting.payroll.terms.approve': 'bar_local.cmd_accounting_payroll_parity',
  'accounting.payroll.config.upsert': 'bar_local.cmd_accounting_payroll_parity',
  'accounting.payroll.config.approve': 'bar_local.cmd_accounting_payroll_parity',
  'accounting.payroll.time.upsert': 'bar_local.cmd_accounting_payroll_parity',
  'accounting.payroll.time.approve': 'bar_local.cmd_accounting_payroll_parity',
  'accounting.payroll.roster.upsert': 'bar_local.cmd_accounting_payroll_roster',
  'accounting.payroll.roster.approve': 'bar_local.cmd_accounting_payroll_roster',
  'accounting.payroll.run.calculate': 'bar_local.cmd_accounting_payroll_run_calculate',
  'accounting.payroll.run.supersede': 'bar_local.cmd_accounting_payroll_supersede',
  'accounting.payroll.export': 'bar_local.cmd_accounting_payroll_parity',
  'accounting.budget.upsert': 'bar_local.cmd_budget_upsert',
  'drawer.period.open': 'bar_local.cmd_drawer_period_open',
  'drawer.period.movement': 'bar_local.cmd_drawer_period_movement',
  'drawer.period.count': 'bar_local.cmd_drawer_period_count',
  'drawer.period.submit': 'bar_local.cmd_drawer_period_submit',
  'drawer.period.review': 'bar_local.cmd_drawer_period_review',
  'drawer.period.handover': 'bar_local.cmd_drawer_period_handover',
  'catalogue.combo.save': 'bar_local.cmd_catalogue_combo_save',
  'catalogue.combo.delete': 'bar_local.cmd_catalogue_combo_delete',
  'catalogue.prep_item.save': 'bar_local.cmd_catalogue_prep_item_save',
  'stock.prep_batch.create': 'bar_local.cmd_stock_prep_batch_create',
  'stock.prep_batch.post': 'bar_local.cmd_stock_prep_batch_post',
  // Additional authoritative local Bar workflows. Each SQL function uses the
  // shared command signature and is granted only to bar_local_runtime.
  'accounting.journal.reverse': 'bar_local.cmd_accounting_journal_reverse',
  'accounting.gl_duplicate.resolve': 'bar_local.cmd_accounting_gl_duplicate_resolve',
  'accounting.pos_mapping.upsert': 'bar_local.cmd_accounting_pos_mapping_upsert',
  'accounting.pos_order.post': 'bar_local.cmd_accounting_pos_order_post',
  'accounting.ap.credit_note.upsert': 'bar_local.cmd_accounting_ap_credit_note_upsert',
  'accounting.ap.credit_note.submit': 'bar_local.cmd_accounting_ap_credit_note_submit',
  'accounting.ap.credit_note.approve': 'bar_local.cmd_accounting_ap_credit_note_approve',
  'accounting.bank.reconciliation.create': 'bar_local.cmd_accounting_bank_reconciliation_create',
  'accounting.bank.reconciliation.complete': 'bar_local.cmd_accounting_bank_reconciliation_complete',
  'accounting.bank.transaction.except': 'bar_local.cmd_accounting_bank_transaction_except',
  'accounting.bank.allocation.propose': 'bar_local.cmd_accounting_bank_allocation_propose',
  'accounting.bank.allocation.review': 'bar_local.cmd_accounting_bank_allocation_review',
  'outlet.upsert': 'bar_local.cmd_outlet_upsert',
  'table.save': 'bar_local.cmd_table_save',
  'reservation.create': 'bar_local.cmd_reservation_create',
  'reservation.update': 'bar_local.cmd_reservation_update',
  'reservation.action': 'bar_local.cmd_reservation_action',
  'waitlist.create': 'bar_local.cmd_waitlist_create',
  'waitlist.update': 'bar_local.cmd_waitlist_update',
  'waitlist.seat': 'bar_local.cmd_waitlist_seat',
  'waitlist.remove': 'bar_local.cmd_waitlist_remove',
  'ticket.status': 'bar_local.cmd_ticket_status',
  'station.save': 'bar_local.cmd_station_save',
  'station.delete': 'bar_local.cmd_station_delete',
  'customer_display.write': 'bar_local.cmd_customer_display_write',
  'device.preferences.update': 'bar_local.cmd_device_preferences_update',
  'owner.addon.set': 'bar_local.cmd_owner_addon_set',
  'lot.register': 'bar_local.cmd_lot_register',
  'lot.expiry.correct': 'bar_local.cmd_lot_expiry_correct'
})

for (const command of Object.keys(COMMANDS)) {
  if (!COMMAND_FUNCTIONS[command]) {
    throw new Error(`Command ${command} is registered in contracts but has no local handler mapping.`)
  }
}

export function approvalHashFor(envelope: Parameters<typeof approvalPayloadHash>[0]): string {
  return approvalPayloadHash(envelope)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export interface ExecuteCommandOptions {
  pool: Pool
  config: ServiceConfig
  tokenHash: string
  deviceId: string
  envelope: Payload
  staffPinVerifier?: { pin_hash: string; pin_salt: string; pin_iterations: number } | null
}

// While a trial or licence is expired, only the explicitly reviewed
// wind-down/reconciliation commands below remain available. This is an
// exact allowlist, NOT a prefix rule (F25): a new drawer period
// (drawer.period.open), a generic cash movement (drawer.movement) or a
// cash-up reopen must not slip through merely because its name starts with
// an exempt prefix. New trading is refused by the database.
const LICENSE_WIND_DOWN_COMMANDS: ReadonlySet<string> = new Set([
  // Owner-consented reporting remains available without a trading licence.
  'briefing.publish',
  'cashup.submit',
  'cashup.handover',
  'cashup.delegated_handover',
  'cashup.review',
  'cashup.proof.attach',
  'drawer.period.count',
  'drawer.period.submit',
  'drawer.period.review',
  'drawer.period.handover',
  'reports.close.approve',
  'shift.close',
  'workforce.attendance.self.clock.out',
  'workforce.attendance.repair_clock_out'
])

export async function executeCommand(options: ExecuteCommandOptions): Promise<CommandOutcome | null> {
  const { pool, config, tokenHash, deviceId, envelope } = options
  const validated = validateEnvelope(envelope)
  if (validated.device_id !== deviceId) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The authenticated device does not match the command envelope.', { httpStatus: 401 })
  }
  const functionName = COMMAND_FUNCTIONS[validated.command]
  if (!functionName) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.COMMAND_NOT_REGISTERED, `Command ${validated.command} is not registered for local Bar authority.`)
  }
  const licenseWindDown = LICENSE_WIND_DOWN_COMMANDS.has(validated.command)
  const sensitivePinChange = validated.command === 'staff.pin.change_own'
  if (sensitivePinChange && !config.setupSecret) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The local service cannot protect this PIN change for exact recovery. No change was submitted.', { httpStatus: 503 })
  }
  const basePayloadHash = operationPayloadHash(validated)
  const payloadHash = sensitivePinChange
    ? createHmac('sha256', config.setupSecret as string).update(basePayloadHash, 'utf8').digest('hex')
    : basePayloadHash
  const approvalHash = sensitivePinChange ? payloadHash : approvalHashFor(validated)
  // F25: an exact replay of an already-committed (or terminally refused)
  // operation resolves its original receipt even after trial expiry or a
  // grant replacement — eligibility gates NEW work, never recovery of work
  // already done. The payload hash must match the stored operation exactly,
  // so a different payload reusing the id still hits claim_operation's
  // IDEMPOTENCY_PAYLOAD_CONFLICT on the normal path below.
  if (!licenseWindDown) {
    const replay = await committedReplayOutcome(pool, tokenHash, deviceId, validated, payloadHash)
    if (replay) return replay
  }
  let dbEnvelope: unknown = validated
  let args: FunctionArgument[]
  // PIN-spelling commands need a business-scoped duplicate check inside the
  // same transaction as the staff write (see transactional path below). The
  // plaintext exists only here, before hashing; SQL only ever sees salted
  // verifiers, so uniqueness cannot be a database constraint on pin_hash.
  const pinCommandPayload = validated.command === 'staff.create' || validated.command === 'staff.update' || sensitivePinChange
    ? object(validated.payload, 'payload')
    : null
  const pinPlaintext = pinCommandPayload && typeof pinCommandPayload.pin === 'string' ? pinCommandPayload.pin : null
  const pinTargetStaffId = validated.command === 'staff.update' && typeof pinCommandPayload?.staff_id === 'string'
    ? pinCommandPayload.staff_id
    : null

  if (validated.command === 'staff.create' || validated.command === 'staff.update') {
    const payload = object(validated.payload, 'payload')
    const secret = typeof payload.pin === 'string' ? hashPin(payload.pin, config.security.pinIterations) : null
    const redactedPayload = { ...payload }
    delete redactedPayload.pin
    dbEnvelope = { ...validated, payload: redactedPayload }
    args = [
      { value: tokenHash },
      { value: deviceId, cast: 'uuid' },
      { value: JSON.stringify(dbEnvelope), cast: 'jsonb' },
      { value: payloadHash },
      { value: approvalHash },
      { value: secret ? JSON.stringify(secret) : null, cast: 'jsonb' }
    ]
  } else if (validated.command === 'cashup.proof.attach') {
    const payload = object(validated.payload, 'payload')
    const fileBytesB64 = String(payload.file_bytes_b64 || '')
    const fileBytes = Buffer.from(fileBytesB64, 'base64')
    if (fileBytes.toString('base64') !== fileBytesB64 || fileBytes.length !== payload.byte_count) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'The cash-up proof bytes do not match their declared size. No attachment was submitted.')
    }
    const redactedPayload = { ...payload }
    delete redactedPayload.file_bytes_b64
    dbEnvelope = { ...validated, payload: redactedPayload }
    args = [
      { value: tokenHash },
      { value: deviceId, cast: 'uuid' },
      { value: JSON.stringify(dbEnvelope), cast: 'jsonb' },
      { value: payloadHash },
      { value: approvalHash },
      { value: fileBytes, cast: 'bytea' }
    ]
  } else if (sensitivePinChange) {
    const payload = object(validated.payload, 'payload')
    const newVerifier = hashPin(payload.pin, config.security.pinIterations)
    const secret = options.staffPinVerifier ? {
      expected_pin_hash: options.staffPinVerifier.pin_hash,
      expected_pin_salt: options.staffPinVerifier.pin_salt,
      expected_pin_iterations: options.staffPinVerifier.pin_iterations,
      new_pin_hash: newVerifier.pin_hash,
      new_pin_salt: newVerifier.pin_salt,
      new_pin_iterations: newVerifier.pin_iterations
    } : null
    dbEnvelope = { ...validated, payload: {} }
    args = [
      { value: tokenHash },
      { value: deviceId, cast: 'uuid' },
      { value: JSON.stringify(dbEnvelope), cast: 'jsonb' },
      { value: payloadHash },
      { value: approvalHash },
      { value: secret ? JSON.stringify(secret) : null, cast: 'jsonb' }
    ]
  } else {
    args = [
      { value: tokenHash },
      { value: deviceId, cast: 'uuid' },
      { value: JSON.stringify(dbEnvelope), cast: 'jsonb' },
      { value: payloadHash },
      { value: approvalHash }
    ]
  }

  let lastError: unknown = new BarLocalError(BAR_LOCAL_ERROR_CODES.INTERNAL_ERROR, 'The local command did not complete.')
  for (let attempt = 0; attempt <= config.security.commandRetries; attempt += 1) {
    try {
      if (pinPlaintext) {
        return await executePinCommandTransactionally(pool, {
          businessId: String(validated.business_id),
          tokenHash,
          deviceId,
          pinPlaintext,
          pinTargetStaffId,
          functionName,
          args,
          licenseWindDown
        })
      }
      // F25: new-work eligibility is asserted inside the mutation
      // transaction (see executeCommandTransactionally), not on a pooled
      // pre-check whose answer can go stale before the mutation starts.
      const result = await executeCommandTransactionally(pool, { licenseWindDown, functionName, args, command: validated.command })
      return result ? validateCommandOutcome(result) : null
    } catch (error) {
      lastError = error
      const retryable = error instanceof BarLocalError
        && error.code === BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE
        && error.retrySameOperation
      if (!retryable || attempt === config.security.commandRetries) throw error
      await sleep(25 * (attempt + 1))
    }
  }
  throw lastError
}

/**
 * Staff PIN writes run under a business-scoped advisory transaction lock so
 * the duplicate check and the staff write commit atomically: two concurrent
 * creates with the same PIN cannot both pass. The check runs AFTER the
 * command inside the same transaction (then rolls everything back on a
 * duplicate), excluding the resulting staff row, so exact journal replay of
 * an already-committed create/update/change still succeeds. Commissioning
 * (single owner) does not pass through here and stays exempt.
 */
async function committedReplayOutcome(
  pool: Pool,
  tokenHash: string,
  deviceId: string,
  validated: ReturnType<typeof validateEnvelope>,
  payloadHash: string
): Promise<CommandOutcome | null> {
  let status: Record<string, unknown> | null = null
  try {
    status = await callFunction<Record<string, unknown>>(pool, 'bar_local.service_operation_status', [
      { value: tokenHash },
      { value: deviceId, cast: 'uuid' },
      { value: String(validated.operation_id), cast: 'uuid' }
    ])
  } catch {
    return null // unknown operation: the normal claim path decides
  }
  if (!status || status.command !== validated.command || status.payload_hash !== payloadHash) return null
  try {
    if (status.status === 'committed') {
      return validateCommandOutcome({ ok: true, outcome: 'committed_local', replayed: true, receipt: status.receipt, result: status.result })
    }
    if (status.status === 'refused') {
      return validateCommandOutcome({ ok: false, outcome: 'refused', replayed: true, error: status.error })
    }
  } catch {
    return null // malformed stored outcome: let claim_operation answer
  }
  return null // executing: normal path
}

async function executeCommandTransactionally(
  pool: Pool,
  options: { licenseWindDown: boolean; functionName: string; args: FunctionArgument[]; command: string }
): Promise<JsonRecord | null> {
  const client: PoolClient = await pool.connect()
  try {
    await client.query('BEGIN')
    // F25: take the authority singleton lock FIRST (service_license_status
    // locks FOR UPDATE and advances the monotonic last-seen clock), so a
    // grant install or licence change either lands before this command's
    // policy snapshot or waits until the whole mutation commits. The final
    // assert below re-evaluates expiry at commit time under the same lock;
    // replays (already-committed/refused receipts) never re-assert.
    if (!options.licenseWindDown) {
      await callFunction(client as unknown as Pool, 'bar_local.service_license_status', [])
      await callFunction(client as unknown as Pool, 'bar_local.assert_operation_addon', [{ value: options.command }])
    }
    const result = await callFunction<JsonRecord>(client as unknown as Pool, options.functionName, options.args)
    if (!options.licenseWindDown && result && result.ok === true && result.replayed !== true) {
      // callFunction (not raw client.query) so the BL001 business code maps
      // to its BarLocalError instead of degrading to INTERNAL_ERROR.
      await callFunction(client as unknown as Pool, 'bar_local.service_assert_trading_license', [])
    }
    await client.query('COMMIT')
    return result
  } catch (error) {
    try { await client.query('ROLLBACK') } catch { /* connection is discarded below */ }
    throw error
  } finally {
    client.release()
  }
}

async function executePinCommandTransactionally(
  pool: Pool,
  options: {
    businessId: string
    tokenHash: string
    deviceId: string
    pinPlaintext: string
    pinTargetStaffId: string | null
    functionName: string
    args: FunctionArgument[]
    licenseWindDown?: boolean
  }
): Promise<CommandOutcome | null> {
  const client: PoolClient = await pool.connect()
  try {
    await client.query('BEGIN')
    // Serialize PIN writers per business for the whole check+write span.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('bar_local.staff_pin:' || $1::uuid::text, 0))`,
      [options.businessId]
    )
    // Lock the authority singleton before the staff write (F25 lock order:
    // advisory PIN lock, then authority, then row locks) so a grant change
    // cannot interleave with the PIN write span.
    if (!options.licenseWindDown) {
      await callFunction(client as unknown as Pool, 'bar_local.service_license_status', [])
    }
    const raw = await callFunction<JsonRecord>(client as unknown as Pool, options.functionName, options.args)
    const outcome = raw ? validateCommandOutcome(raw) : null
    if (!options.licenseWindDown && outcome?.outcome === 'committed_local' && outcome.replayed !== true) {
      await callFunction(client as unknown as Pool, 'bar_local.service_assert_trading_license', [])
    }
    if (outcome?.outcome === 'committed_local') {
      const resultRecord = outcome.result && typeof outcome.result === 'object' && !Array.isArray(outcome.result)
        ? outcome.result as Record<string, unknown>
        : null
      const excludeStaffId = typeof resultRecord?.staff_id === 'string' ? resultRecord.staff_id : options.pinTargetStaffId
      await assertPinNotDuplicate(client, options.tokenHash, options.deviceId, options.pinPlaintext, excludeStaffId)
    }
    await client.query('COMMIT')
    return outcome
  } catch (error) {
    try { await client.query('ROLLBACK') } catch { /* connection is discarded below */ }
    throw error
  } finally {
    client.release()
  }
}

async function assertPinNotDuplicate(
  client: PoolClient,
  tokenHash: string,
  deviceId: string,
  pinPlaintext: string,
  excludeStaffId: string | null
): Promise<void> {
  // The runtime role cannot SELECT bar_local.staff directly; verifiers come
  // from the session-bound SECURITY DEFINER reader (business from session).
  const verifiers = await callFunction<unknown>(client as unknown as Pool, 'bar_local.service_staff_pin_verifiers', [
    { value: tokenHash },
    { value: deviceId, cast: 'uuid' }
  ])
  const rows = (Array.isArray(verifiers) ? verifiers : []).filter(
    (row): row is { staff_id: string; pin_hash: string; pin_salt: string; pin_iterations: number } =>
      typeof row === 'object' && row !== null && !Array.isArray(row)
      && (row as Record<string, unknown>).staff_id !== excludeStaffId
  )
  if (rows.length > 128) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'This Bar has too many operators to verify a unique PIN safely. Ask the owner to review staff PINs before changing this PIN. No change was made.', { httpStatus: 400 })
  }
  for (let index = 0; index < rows.length; index += 4) {
    const batch = rows.slice(index, index + 4)
    const matches = await Promise.all(batch.map((row) => verifyPinAsync(pinPlaintext, row)))
    if (matches.some(Boolean)) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'This PIN is already used by another operator on this Bar. Choose a different PIN. No change was made.', { httpStatus: 400 })
    }
  }
}
