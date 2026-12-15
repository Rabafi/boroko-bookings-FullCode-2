// F06 dual-copy fixture (independent audit 2026-12-14): the Legacy
// posHardwareAdapter decline classification was only source-text checked.
// These are the same bridge fixtures as tests/pos-hardware-adapter.test.mjs
// (Modern copy), run here against the Legacy copy: only a correlated final
// decline may be labelled safely declined; pending, mismatched, generic
// and non-2xx answers stay unresolved and must never read as "no charge".
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { normalizePosHardwareSettings, sendPaymentTerminalTotal } from '../src/main/hardware/posHardwareAdapter.js';

let server;
let port;

before(async () => {
  server = http.createServer((request, response) => {
    let rawBody = '';
    request.on('data', (chunk) => { rawBody += chunk; });
    request.on('end', () => {
      const path = request.url || '/';
      let echoedRequestId = null;
      try { echoedRequestId = JSON.parse(rawBody)?.request_id ?? null; } catch { echoedRequestId = null; }
      response.setHeader('content-type', 'application/json');
      if (path === '/nested') response.end(JSON.stringify({ data: { approved: true, auth_code: 'N-1', amount: 12.5, currency: 'BWP', request_id: echoedRequestId } }));
      else if (path === '/visa') response.end(JSON.stringify({ response_code: '00', auth_code: 'V-9', amount: 20, currency: 'BWP', request_id: echoedRequestId }));
      else if (path === '/declined') response.end(JSON.stringify({ status: 'declined', message: 'Insufficient funds', amount: 20, currency: 'BWP', request_id: echoedRequestId }));
      else if (path === '/declined-success') response.end(JSON.stringify({ success: true, approved: false, status: 'declined', message: 'Declined by issuer', amount: 20, currency: 'BWP', request_id: echoedRequestId }));
      // F06: an uncorrelated or generic failure answer is never "safe to retry".
      else if (path === '/late-negative') response.end(JSON.stringify({ status: 'declined', message: 'late answer for an earlier request' }));
      else if (path === '/generic-error') response.end(JSON.stringify({ success: true, status: 'error', error: 'terminal internal error', amount: 20, currency: 'BWP', request_id: echoedRequestId }));
      else if (path === '/pending') response.end(JSON.stringify({ success: true, status: 'pending' }));
      else if (path === '/no-evidence') response.end(JSON.stringify({ success: true }));
      else if (path === '/wrong-request') response.end(JSON.stringify({ approved: true, transaction_id: 'TX-X', amount: 20, currency: 'BWP', request_id: 'someone-elses-request' }));
      // §1.1 classifier parity probes: replies that must never release a final
      // approval or a final no-charge (mirrors the Modern copy fixtures).
      else if (path === '/missing-echo-approval') response.end(JSON.stringify({ approved: true, auth_code: 'M-1', amount: 20, currency: 'BWP' }));
      else if (path === '/missing-echo-decline') response.end(JSON.stringify({ status: 'declined', message: 'Insufficient funds', amount: 20, currency: 'BWP' }));
      else if (path === '/generic-approved-false') response.end(JSON.stringify({ approved: false, message: 'not approved', amount: 20, currency: 'BWP', request_id: echoedRequestId }));
      else if (path === '/contradictory-false-approved') response.end(JSON.stringify({ approved: false, status: 'approved', auth_code: 'C-1', amount: 20, currency: 'BWP', request_id: echoedRequestId }));
      else if (path === '/contradictory-true-declined') response.end(JSON.stringify({ approved: true, status: 'declined', auth_code: 'C-2', amount: 20, currency: 'BWP', request_id: echoedRequestId }));
      else if (path === '/decline-amount-mismatch') response.end(JSON.stringify({ status: 'declined', message: 'Insufficient funds', amount: 21, currency: 'BWP', request_id: echoedRequestId }));
      else if (path === '/decline-currency-mismatch') response.end(JSON.stringify({ status: 'declined', message: 'Insufficient funds', amount: 20, currency: 'ZAR', request_id: echoedRequestId }));
      else if (path === '/decline-missing-amount') response.end(JSON.stringify({ status: 'declined', message: 'Insufficient funds', currency: 'BWP', request_id: echoedRequestId }));
      else if (path === '/approval-fraction-amount') response.end(JSON.stringify({ approved: true, auth_code: 'F-1', amount: 19.999, currency: 'BWP', request_id: echoedRequestId }));
      else if (path === '/approval-non00-response') response.end(JSON.stringify({ approved: true, response_code: '05', auth_code: 'R-1', amount: 20, currency: 'BWP', request_id: echoedRequestId }));
      else if (path === '/approval-string-amount') response.end(JSON.stringify({ approved: true, auth_code: 'S-1', amount: '20.00', currency: 'BWP', request_id: echoedRequestId }));
      else if (path === '/decline-string-amount') response.end(JSON.stringify({ status: 'declined', message: 'Insufficient funds', amount: '20.00', currency: 'BWP', request_id: echoedRequestId }));
      // Exact independent-audit F06 probe replies (amounts as JSON numbers;
      // request_id e166993f-83df-4465-bf1a-b8b81515b276, amount 20, BWP).
      else if (path === '/audit-matching') response.end(JSON.stringify({ status: 'declined', request_id: echoedRequestId, amount: 20, currency: 'BWP' }));
      else if (path === '/audit-missing-request-echo') response.end(JSON.stringify({ status: 'declined', amount: 20, currency: 'BWP' }));
      else if (path === '/audit-wrong-amount-currency') response.end(JSON.stringify({ status: 'declined', request_id: echoedRequestId, amount: 21, currency: 'USD' }));
      else if (path === '/audit-contradictory') response.end(JSON.stringify({ status: 'approved', approved: false, request_id: echoedRequestId, amount: 20, currency: 'BWP' }));
      else { response.statusCode = 500; response.end(JSON.stringify({ error: 'bridge exploded' })); }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const cardSettings = (path) => normalizePosHardwareSettings({
  payment_terminal_mode: 'local_bridge',
  payment_terminal_provider: 'Test Bank',
  payment_terminal_name: 'Till terminal',
  payment_terminal_bridge_url: `http://127.0.0.1:${port}${path}`,
  payment_terminal_timeout_ms: 5000
});

test('F06 Legacy: correlated approvals still succeed (nested and 00+auth_code)', async () => {
  const nestedApproval = await sendPaymentTerminalTotal(cardSettings('/nested'), { amount: 12.5 });
  assert.equal(nestedApproval.success, true);
  assert.equal(nestedApproval.approval_code, 'N-1');
  const visaApproval = await sendPaymentTerminalTotal(cardSettings('/visa'), { amount: 20 });
  assert.equal(visaApproval.success, true);
  assert.equal(visaApproval.approval_code, 'V-9');
});

test('F06 Legacy: a correlated definitive decline is safely declined', async () => {
  const declined = await sendPaymentTerminalTotal(cardSettings('/declined'), { amount: 20 });
  assert.equal(declined.success, false);
  assert.equal(declined.declined, true);
  assert.equal(declined.unresolved, false);
  assert.match(String(declined.error), /Insufficient funds/);
  // Transport success must never outrank an explicit decline.
  const declinedSuccess = await sendPaymentTerminalTotal(cardSettings('/declined-success'), { amount: 20 });
  assert.equal(declinedSuccess.success, false);
  assert.equal(declinedSuccess.approved, false);
  assert.equal(declinedSuccess.declined, true);
  assert.equal(declinedSuccess.unresolved, false);
});

test('F06 Legacy: late, generic and pending answers stay unresolved, never safely declined', async () => {
  // A decline that does not echo this request (late/stale answer) stays
  // unresolved — the terminal may have captured for the earlier attempt.
  const lateNegative = await sendPaymentTerminalTotal(cardSettings('/late-negative'), { amount: 20 });
  assert.equal(lateNegative.success, false);
  assert.equal(lateNegative.declined, false);
  assert.equal(lateNegative.unresolved, true);
  // Even a correlated generic error is not a final no-charge outcome.
  const genericError = await sendPaymentTerminalTotal(cardSettings('/generic-error'), { amount: 20 });
  assert.equal(genericError.success, false);
  assert.equal(genericError.declined, false);
  assert.equal(genericError.unresolved, true);
  const pendingReply = await sendPaymentTerminalTotal(cardSettings('/pending'), { amount: 20 });
  assert.equal(pendingReply.success, false);
  assert.equal(pendingReply.approved, false);
  assert.equal(pendingReply.declined, false);
  assert.equal(pendingReply.unresolved, true);
  // Approval without provider evidence is unresolved, never paid.
  const noEvidence = await sendPaymentTerminalTotal(cardSettings('/no-evidence'), { amount: 20 });
  assert.equal(noEvidence.success, false);
  assert.equal(noEvidence.approved, false);
  assert.equal(noEvidence.unresolved, true);
});

// §1.1 terminal classifier parity (F05–F08), Legacy copy: a final approval
// or a final no-charge requires the same request id echoed back, the exact
// minor-unit amount, a currency match and a documented provider signal with
// no contradictory fields. Everything else stays unresolved.
const terminalRequestId = '11111111-2222-4333-8444-555555555555';
const terminalData = { amount: 20, currency: 'BWP', request_id: terminalRequestId };

test('§1.1 Legacy: missing request echo never releases approval or no-charge', async () => {
  const missingEchoApproval = await sendPaymentTerminalTotal(cardSettings('/missing-echo-approval'), terminalData);
  assert.equal(missingEchoApproval.success, false);
  assert.equal(missingEchoApproval.approved, false);
  assert.equal(missingEchoApproval.declined, false);
  assert.equal(missingEchoApproval.unresolved, true);
  const missingEchoDecline = await sendPaymentTerminalTotal(cardSettings('/missing-echo-decline'), terminalData);
  assert.equal(missingEchoDecline.success, false);
  assert.equal(missingEchoDecline.approved, false);
  assert.equal(missingEchoDecline.declined, false);
  assert.equal(missingEchoDecline.unresolved, true);
});

test('§1.1 Legacy: generic approved:false and contradictory fields stay unresolved', async () => {
  const genericApprovedFalse = await sendPaymentTerminalTotal(cardSettings('/generic-approved-false'), terminalData);
  assert.equal(genericApprovedFalse.success, false);
  assert.equal(genericApprovedFalse.declined, false);
  assert.equal(genericApprovedFalse.unresolved, true);
  const contradictoryFalseApproved = await sendPaymentTerminalTotal(cardSettings('/contradictory-false-approved'), terminalData);
  assert.equal(contradictoryFalseApproved.success, false);
  assert.equal(contradictoryFalseApproved.declined, false);
  assert.equal(contradictoryFalseApproved.unresolved, true);
  const contradictoryTrueDeclined = await sendPaymentTerminalTotal(cardSettings('/contradictory-true-declined'), terminalData);
  assert.equal(contradictoryTrueDeclined.success, false);
  assert.equal(contradictoryTrueDeclined.declined, false);
  assert.equal(contradictoryTrueDeclined.unresolved, true);
});

test('§1.1 Legacy: amount/currency must match exactly; valid string amounts release', async () => {
  const declineAmountMismatch = await sendPaymentTerminalTotal(cardSettings('/decline-amount-mismatch'), terminalData);
  assert.equal(declineAmountMismatch.success, false);
  assert.equal(declineAmountMismatch.declined, false);
  assert.equal(declineAmountMismatch.unresolved, true);
  const declineCurrencyMismatch = await sendPaymentTerminalTotal(cardSettings('/decline-currency-mismatch'), terminalData);
  assert.equal(declineCurrencyMismatch.success, false);
  assert.equal(declineCurrencyMismatch.declined, false);
  assert.equal(declineCurrencyMismatch.unresolved, true);
  const declineMissingAmount = await sendPaymentTerminalTotal(cardSettings('/decline-missing-amount'), terminalData);
  assert.equal(declineMissingAmount.success, false);
  assert.equal(declineMissingAmount.declined, false);
  assert.equal(declineMissingAmount.unresolved, true);
  const approvalFractionAmount = await sendPaymentTerminalTotal(cardSettings('/approval-fraction-amount'), terminalData);
  assert.equal(approvalFractionAmount.success, false);
  assert.equal(approvalFractionAmount.approved, false);
  assert.equal(approvalFractionAmount.unresolved, true);
  const approvalNon00Response = await sendPaymentTerminalTotal(cardSettings('/approval-non00-response'), terminalData);
  assert.equal(approvalNon00Response.success, false);
  assert.equal(approvalNon00Response.approved, false);
  assert.equal(approvalNon00Response.unresolved, true);
  // Exact correlated outcomes still release, with fixed-decimal string amounts.
  const approvalStringAmount = await sendPaymentTerminalTotal(cardSettings('/approval-string-amount'), terminalData);
  assert.equal(approvalStringAmount.success, true);
  assert.equal(approvalStringAmount.approved, true);
  assert.equal(approvalStringAmount.approval_code, 'S-1');
  const declineStringAmount = await sendPaymentTerminalTotal(cardSettings('/decline-string-amount'), terminalData);
  assert.equal(declineStringAmount.success, false);
  assert.equal(declineStringAmount.declined, true);
  assert.equal(declineStringAmount.unresolved, false);
});

test('§1.1 Legacy: exact audit F06 probes — only the fully matching decline releases', async () => {
  const auditData = { amount: 20, currency: 'BWP', request_id: 'e166993f-83df-4465-bf1a-b8b81515b276', test: true };
  const matching = await sendPaymentTerminalTotal(cardSettings('/audit-matching'), auditData);
  assert.equal(matching.declined, true);
  assert.equal(matching.unresolved, false);
  const missingRequestEcho = await sendPaymentTerminalTotal(cardSettings('/audit-missing-request-echo'), auditData);
  assert.equal(missingRequestEcho.declined, false);
  assert.equal(missingRequestEcho.unresolved, true);
  const wrongAmountAndCurrency = await sendPaymentTerminalTotal(cardSettings('/audit-wrong-amount-currency'), auditData);
  assert.equal(wrongAmountAndCurrency.declined, false);
  assert.equal(wrongAmountAndCurrency.unresolved, true);
  const contradictory = await sendPaymentTerminalTotal(cardSettings('/audit-contradictory'), auditData);
  assert.equal(contradictory.declined, false);
  assert.equal(contradictory.unresolved, true);
});

test('F06 Legacy: mismatched approval evidence and non-2xx stay unresolved', async () => {
  // Evidence bound to a different request id is unresolved, never paid.
  const wrongRequest = await sendPaymentTerminalTotal(cardSettings('/wrong-request'), { amount: 20 });
  assert.equal(wrongRequest.success, false);
  assert.equal(wrongRequest.approved, false);
  assert.equal(wrongRequest.unresolved, true);
  // A bridge HTTP failure after dispatch cannot prove "no charge".
  const broken = await sendPaymentTerminalTotal(cardSettings('/broken'), { amount: 20 });
  assert.equal(broken.success, false);
  assert.equal(broken.approved, false);
  assert.equal(broken.unresolved, true);
  assert.match(String(broken.error), /bridge exploded/);
});
