import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildCashDrawerPulse,
  buildEscPosReceipt,
  normalizePosHardwareSettings,
  sendPaymentTerminalTotal
} from '../src/main/hardware/posHardwareAdapter.js'
import { setTerminalDispatchJournalPath } from '../src/main/hardware/terminalDispatchJournal.js'

const settings = normalizePosHardwareSettings({
  receipt_print_mode: 'escpos',
  escpos_enabled: true,
  receipt_paper_width: '58mm',
  escpos_network_host: '192.168.1.50',
  escpos_network_port: '9100',
  cash_drawer_enabled: true,
  cash_drawer_pin: '1',
  cash_drawer_pulse_on_ms: '60',
  cash_drawer_pulse_off_ms: '240'
})

assert.equal(settings.receipt_print_mode, 'escpos')
assert.equal(settings.escpos_network_port, 9100)
assert.equal(settings.cash_drawer_pin, '1')

const pulse = buildCashDrawerPulse(settings)
assert.deepEqual([...pulse.slice(0, 3)], [0x1b, 0x70, 1])
assert.equal(pulse.length, 5)

const receipt = buildEscPosReceipt({
  id: 'abc123',
  receipt_number: 'R-100',
  walk_in_name: 'Test Guest',
  payment_method: 'cash',
  pos_order_items: [
    { item_name: 'Coffee', quantity: 2, unit_price: 15 },
    { item_name: 'Breakfast Plate', quantity: 1, unit_price: 85 }
  ],
  gross_total: 115,
  total: 115,
  created_at: '2026-06-12T12:00:00.000Z'
}, {
  lodge_name: 'Boroko Lodge',
  currency: 'P',
  vat_number: 'VAT123'
}, settings, { openDrawer: 'before' })

assert.equal(receipt[0], 0x1b)
assert.equal(receipt[1], 0x40)
assert.ok(receipt.includes(Buffer.from('Boroko Lodge')))
assert.ok(receipt.includes(Buffer.from('Coffee')))
assert.ok(receipt.includes(Buffer.from('TOTAL')))
assert.ok(receipt.includes(pulse))
// Default output keeps the generic closing line.
assert.ok(receipt.includes(Buffer.from('Thank you for your business')))

const order = {
  receipt_number: 'R-101',
  pos_order_items: [{ item_name: 'Water', quantity: 1, unit_price: 5 }],
  total: 5,
  created_at: '2026-06-12T12:00:00.000Z'
}
// A configured footer is printed instead of the generic line.
const customFooter = buildEscPosReceipt(order, {
  lodge_name: 'Boroko Lodge', currency: 'P',
  receipt_footer: 'No refunds after opening.',
  website: 'https://boroko.example'
}, settings, { includeWebsite: true })
assert.ok(customFooter.includes(Buffer.from('No refunds after opening.')))
assert.ok(customFooter.includes(Buffer.from('https://boroko.example')))
assert.ok(!customFooter.includes(Buffer.from('Thank you for your business')))
// The local caller can suppress the default footer when none is configured.
const noDefaultFooter = buildEscPosReceipt(order, { lodge_name: 'Boroko Lodge', currency: 'P' }, settings, { defaultFooter: false })
assert.ok(!noDefaultFooter.includes(Buffer.from('Thank you for your business')))

// Card-terminal bridge: the same local HTTP contract must tolerate the
// response shapes different bank/terminal suppliers use.
const bridgeServer = http.createServer((request, response) => {
  let rawBody = ''
  request.on('data', (chunk) => { rawBody += chunk })
  request.on('end', () => {
    const path = request.url || '/'
    let echoedRequestId = null
    try { echoedRequestId = JSON.parse(rawBody)?.request_id ?? null } catch { echoedRequestId = null }
    response.setHeader('content-type', 'application/json')
    if (path === '/nested') response.end(JSON.stringify({ data: { approved: true, auth_code: 'N-1', amount: 12.5, currency: 'BWP', request_id: echoedRequestId } }))
    else if (path === '/visa') response.end(JSON.stringify({ response_code: '00', auth_code: 'V-9', amount: 20, currency: 'BWP', request_id: echoedRequestId }))
    else if (path === '/bare-code') response.end(JSON.stringify({ response_code: '00' }))
    else if (path === '/declined') response.end(JSON.stringify({ status: 'declined', message: 'Insufficient funds', amount: 20, currency: 'BWP', request_id: echoedRequestId }))
    else if (path === '/declined-success') response.end(JSON.stringify({ success: true, approved: false, status: 'declined', message: 'Declined by issuer', amount: 20, currency: 'BWP', request_id: echoedRequestId }))
    // F06: an uncorrelated or generic failure answer is never "safe to retry".
    else if (path === '/late-negative') response.end(JSON.stringify({ status: 'declined', message: 'late answer for an earlier request' }))
    else if (path === '/generic-error') response.end(JSON.stringify({ success: true, status: 'error', error: 'terminal internal error', amount: 20, currency: 'BWP', request_id: echoedRequestId }))
    else if (path === '/pending') response.end(JSON.stringify({ success: true, status: 'pending' }))
    else if (path === '/no-evidence') response.end(JSON.stringify({ success: true }))
    else if (path === '/approved-ref') response.end(JSON.stringify({ approved: true, transaction_id: 'TX-9', amount: 20, currency: 'BWP', request_id: echoedRequestId }))
    else if (path === '/wrong-request') response.end(JSON.stringify({ approved: true, transaction_id: 'TX-X', amount: 20, currency: 'BWP', request_id: 'someone-elses-request' }))
    // §1.1 classifier parity probes: replies that must never release a final
    // approval or a final no-charge (see assertions below).
    else if (path === '/missing-echo-approval') response.end(JSON.stringify({ approved: true, auth_code: 'M-1', amount: 20, currency: 'BWP' }))
    else if (path === '/missing-echo-decline') response.end(JSON.stringify({ status: 'declined', message: 'Insufficient funds', amount: 20, currency: 'BWP' }))
    else if (path === '/generic-approved-false') response.end(JSON.stringify({ approved: false, message: 'not approved', amount: 20, currency: 'BWP', request_id: echoedRequestId }))
    else if (path === '/contradictory-false-approved') response.end(JSON.stringify({ approved: false, status: 'approved', auth_code: 'C-1', amount: 20, currency: 'BWP', request_id: echoedRequestId }))
    else if (path === '/contradictory-true-declined') response.end(JSON.stringify({ approved: true, status: 'declined', auth_code: 'C-2', amount: 20, currency: 'BWP', request_id: echoedRequestId }))
    else if (path === '/decline-amount-mismatch') response.end(JSON.stringify({ status: 'declined', message: 'Insufficient funds', amount: 21, currency: 'BWP', request_id: echoedRequestId }))
    else if (path === '/decline-currency-mismatch') response.end(JSON.stringify({ status: 'declined', message: 'Insufficient funds', amount: 20, currency: 'ZAR', request_id: echoedRequestId }))
    else if (path === '/decline-missing-amount') response.end(JSON.stringify({ status: 'declined', message: 'Insufficient funds', currency: 'BWP', request_id: echoedRequestId }))
    else if (path === '/approval-fraction-amount') response.end(JSON.stringify({ approved: true, auth_code: 'F-1', amount: 19.999, currency: 'BWP', request_id: echoedRequestId }))
    else if (path === '/approval-non00-response') response.end(JSON.stringify({ approved: true, response_code: '05', auth_code: 'R-1', amount: 20, currency: 'BWP', request_id: echoedRequestId }))
    else if (path === '/approval-string-amount') response.end(JSON.stringify({ approved: true, auth_code: 'S-1', amount: '20.00', currency: 'BWP', request_id: echoedRequestId }))
    else if (path === '/decline-string-amount') response.end(JSON.stringify({ status: 'declined', message: 'Insufficient funds', amount: '20.00', currency: 'BWP', request_id: echoedRequestId }))
    // Exact independent-audit F06 probe replies (amounts as JSON numbers;
    // request_id e166993f-83df-4465-bf1a-b8b81515b276, amount 20, BWP).
    else if (path === '/audit-matching') response.end(JSON.stringify({ status: 'declined', request_id: echoedRequestId, amount: 20, currency: 'BWP' }))
    else if (path === '/audit-missing-request-echo') response.end(JSON.stringify({ status: 'declined', amount: 20, currency: 'BWP' }))
    else if (path === '/audit-wrong-amount-currency') response.end(JSON.stringify({ status: 'declined', request_id: echoedRequestId, amount: 21, currency: 'USD' }))
    else if (path === '/audit-contradictory') response.end(JSON.stringify({ status: 'approved', approved: false, request_id: echoedRequestId, amount: 20, currency: 'BWP' }))
    else { response.statusCode = 500; response.end(JSON.stringify({ error: 'bridge exploded' })) }
  })
})
await new Promise((resolve) => bridgeServer.listen(0, '127.0.0.1', resolve))
const bridgePort = bridgeServer.address().port
const cardSettings = (path) => normalizePosHardwareSettings({
  payment_terminal_mode: 'local_bridge',
  payment_terminal_provider: 'Test Bank',
  payment_terminal_name: 'Till terminal',
  payment_terminal_bridge_url: `http://127.0.0.1:${bridgePort}${path}`,
  payment_terminal_timeout_ms: 5000
})

// R12: a dispatching charge is journalled before the bridge call and is
// refused (not_charged_journal) when no journal can be written. In plain
// Node there is no Electron userData path, so inject a synthetic journal
// file for these classification cases; fail-closed behaviour without one
// is covered by tests/bar-local/terminal-dispatch-journal.test.mjs.
const journalDir = mkdtempSync(join(tmpdir(), 'tsa-terminal-dispatch-test-'))
setTerminalDispatchJournalPath(join(journalDir, 'terminal-dispatch.jsonl'))

const nestedApproval = await sendPaymentTerminalTotal(cardSettings('/nested'), { amount: 12.5 })
assert.equal(nestedApproval.success, true)
assert.equal(nestedApproval.approval_code, 'N-1')
const visaApproval = await sendPaymentTerminalTotal(cardSettings('/visa'), { amount: 20 })
assert.equal(visaApproval.success, true)
assert.equal(visaApproval.approval_code, 'V-9')
// A bare response code 00 with no approval code is not proof of payment.
const bareCode = await sendPaymentTerminalTotal(cardSettings('/bare-code'), { amount: 20 })
assert.equal(bareCode.success, false)
const declined = await sendPaymentTerminalTotal(cardSettings('/declined'), { amount: 20 })
assert.equal(declined.success, false)
assert.match(String(declined.error), /Insufficient funds/)
// Transport success must never outrank an explicit decline or pending state,
// and approval without provider evidence is unresolved, never paid.
const declinedSuccess = await sendPaymentTerminalTotal(cardSettings('/declined-success'), { amount: 20 })
assert.equal(declinedSuccess.success, false)
assert.equal(declinedSuccess.approved, false)
assert.equal(declinedSuccess.declined, true)
// F06: a decline that does not echo this request (late/stale answer) stays
// unresolved — the terminal may have captured for the earlier attempt.
const lateNegative = await sendPaymentTerminalTotal(cardSettings('/late-negative'), { amount: 20 })
assert.equal(lateNegative.success, false)
assert.equal(lateNegative.declined, false)
assert.equal(lateNegative.unresolved, true)
// F06: even a correlated generic error is not a final no-charge outcome.
const genericError = await sendPaymentTerminalTotal(cardSettings('/generic-error'), { amount: 20 })
assert.equal(genericError.success, false)
assert.equal(genericError.declined, false)
assert.equal(genericError.unresolved, true)
const pendingReply = await sendPaymentTerminalTotal(cardSettings('/pending'), { amount: 20 })
assert.equal(pendingReply.success, false)
assert.equal(pendingReply.approved, false)
assert.equal(pendingReply.unresolved, true)
const noEvidence = await sendPaymentTerminalTotal(cardSettings('/no-evidence'), { amount: 20 })
assert.equal(noEvidence.success, false)
assert.equal(noEvidence.approved, false)
assert.equal(noEvidence.unresolved, true)
const approvedRef = await sendPaymentTerminalTotal(cardSettings('/approved-ref'), { amount: 20 })
assert.equal(approvedRef.success, true)
assert.equal(approvedRef.reference, 'TX-9')
// Evidence bound to a different request id is unresolved, never paid.
const wrongRequest = await sendPaymentTerminalTotal(cardSettings('/wrong-request'), { amount: 20 })
assert.equal(wrongRequest.success, false)
assert.equal(wrongRequest.approved, false)
assert.equal(wrongRequest.unresolved, true)
const broken = await sendPaymentTerminalTotal(cardSettings('/broken'), { amount: 20 })
assert.equal(broken.success, false)
assert.match(String(broken.error), /bridge exploded/)

// §1.1 terminal classifier parity (F05–F08): a final approval or a final
// no-charge requires the same request id echoed back, the exact minor-unit
// amount, a currency match and a documented provider signal with no
// contradictory fields. Everything else stays unresolved.
const terminalRequestId = '11111111-2222-4333-8444-555555555555'
const terminalData = { amount: 20, currency: 'BWP', request_id: terminalRequestId }
// (i) Missing request echo: neither an approval nor a no-charge may release.
const missingEchoApproval = await sendPaymentTerminalTotal(cardSettings('/missing-echo-approval'), terminalData)
assert.equal(missingEchoApproval.success, false)
assert.equal(missingEchoApproval.approved, false)
assert.equal(missingEchoApproval.declined, false)
assert.equal(missingEchoApproval.unresolved, true)
const missingEchoDecline = await sendPaymentTerminalTotal(cardSettings('/missing-echo-decline'), terminalData)
assert.equal(missingEchoDecline.success, false)
assert.equal(missingEchoDecline.approved, false)
assert.equal(missingEchoDecline.declined, false)
assert.equal(missingEchoDecline.unresolved, true)
// (ii) A generic approved:false and contradictory approval/decline fields
// are unresolved, never a final no-charge.
const genericApprovedFalse = await sendPaymentTerminalTotal(cardSettings('/generic-approved-false'), terminalData)
assert.equal(genericApprovedFalse.success, false)
assert.equal(genericApprovedFalse.declined, false)
assert.equal(genericApprovedFalse.unresolved, true)
const contradictoryFalseApproved = await sendPaymentTerminalTotal(cardSettings('/contradictory-false-approved'), terminalData)
assert.equal(contradictoryFalseApproved.success, false)
assert.equal(contradictoryFalseApproved.declined, false)
assert.equal(contradictoryFalseApproved.unresolved, true)
const contradictoryTrueDeclined = await sendPaymentTerminalTotal(cardSettings('/contradictory-true-declined'), terminalData)
assert.equal(contradictoryTrueDeclined.success, false)
assert.equal(contradictoryTrueDeclined.declined, false)
assert.equal(contradictoryTrueDeclined.unresolved, true)
// (iii) Amount/currency must match the request exactly (minor units, no
// float rounding), for approvals and no-charges alike.
const declineAmountMismatch = await sendPaymentTerminalTotal(cardSettings('/decline-amount-mismatch'), terminalData)
assert.equal(declineAmountMismatch.success, false)
assert.equal(declineAmountMismatch.declined, false)
assert.equal(declineAmountMismatch.unresolved, true)
const declineCurrencyMismatch = await sendPaymentTerminalTotal(cardSettings('/decline-currency-mismatch'), terminalData)
assert.equal(declineCurrencyMismatch.success, false)
assert.equal(declineCurrencyMismatch.declined, false)
assert.equal(declineCurrencyMismatch.unresolved, true)
const declineMissingAmount = await sendPaymentTerminalTotal(cardSettings('/decline-missing-amount'), terminalData)
assert.equal(declineMissingAmount.success, false)
assert.equal(declineMissingAmount.declined, false)
assert.equal(declineMissingAmount.unresolved, true)
const approvalFractionAmount = await sendPaymentTerminalTotal(cardSettings('/approval-fraction-amount'), terminalData)
assert.equal(approvalFractionAmount.success, false)
assert.equal(approvalFractionAmount.approved, false)
assert.equal(approvalFractionAmount.unresolved, true)
const approvalNon00Response = await sendPaymentTerminalTotal(cardSettings('/approval-non00-response'), terminalData)
assert.equal(approvalNon00Response.success, false)
assert.equal(approvalNon00Response.approved, false)
assert.equal(approvalNon00Response.unresolved, true)
// Exact correlated outcomes still release, with fixed-decimal string amounts.
const approvalStringAmount = await sendPaymentTerminalTotal(cardSettings('/approval-string-amount'), terminalData)
assert.equal(approvalStringAmount.success, true)
assert.equal(approvalStringAmount.approved, true)
assert.equal(approvalStringAmount.approval_code, 'S-1')
const declineStringAmount = await sendPaymentTerminalTotal(cardSettings('/decline-string-amount'), terminalData)
assert.equal(declineStringAmount.success, false)
assert.equal(declineStringAmount.declined, true)
assert.equal(declineStringAmount.unresolved, false)
// Exact audit F06 probes: only the fully matching decline releases.
const auditData = { amount: 20, currency: 'BWP', request_id: 'e166993f-83df-4465-bf1a-b8b81515b276', test: true }
const auditMatching = await sendPaymentTerminalTotal(cardSettings('/audit-matching'), auditData)
assert.equal(auditMatching.declined, true)
assert.equal(auditMatching.unresolved, false)
const auditMissingEcho = await sendPaymentTerminalTotal(cardSettings('/audit-missing-request-echo'), auditData)
assert.equal(auditMissingEcho.declined, false)
assert.equal(auditMissingEcho.unresolved, true)
const auditWrongAmountCurrency = await sendPaymentTerminalTotal(cardSettings('/audit-wrong-amount-currency'), auditData)
assert.equal(auditWrongAmountCurrency.declined, false)
assert.equal(auditWrongAmountCurrency.unresolved, true)
const auditContradictory = await sendPaymentTerminalTotal(cardSettings('/audit-contradictory'), auditData)
assert.equal(auditContradictory.declined, false)
assert.equal(auditContradictory.unresolved, true)
setTerminalDispatchJournalPath(null)
rmSync(journalDir, { recursive: true, force: true })
await new Promise((resolve) => bridgeServer.close(resolve))

console.log('pos-hardware-adapter: ok')
