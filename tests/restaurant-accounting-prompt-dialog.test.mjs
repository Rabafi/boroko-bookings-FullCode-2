import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');
const dialogPath = 'src/renderer/src/components/restaurant-accounting/AccountingPromptDialog.jsx';
const apPath = 'src/renderer/src/components/restaurant-accounting/RestaurantAccountsPayable.jsx';
const ledgerPath = 'src/renderer/src/components/restaurant-accounting/RestaurantGeneralLedger.jsx';
const statementsPath = 'src/renderer/src/components/restaurant-accounting/RestaurantBalanceSheet.jsx';
const taxPath = 'src/renderer/src/components/restaurant-accounting/RestaurantTaxReturns.jsx';
const bankPath = 'src/renderer/src/components/restaurant-accounting/RestaurantBankReconciliation.jsx';
const payrollPath = 'src/renderer/src/components/restaurant-accounting/RestaurantPayroll.jsx';

const dialog = read(dialogPath);
const ap = read(apPath);
const ledger = read(ledgerPath);
const statements = read(statementsPath);
const tax = read(taxPath);
const bank = read(bankPath);
const payroll = read(payrollPath);

const promptCalls = (source) => source.match(/window\.prompt\(/g) || [];
const pinSites = (source) => source.match(/await promptText\(\{kind:'pin'|await promptText\(\{ kind: 'pin'/g) || [];
const textSites = (source) => source.match(/await promptText\(\{kind:'text'|await promptText\(\{ kind: 'text'/g) || [];

// Transform the JSX in memory (no disk build) and execute it against inert
// react/UI stubs so the pure submit-guard logic is unit-tested for real.
function loadDialogModule() {
  const code = esbuild.transformSync(dialog, { loader: 'jsx', format: 'cjs', target: 'es2022', jsx: 'automatic' }).code;
  const fakeRequire = (id) => {
    if (id === 'react') {
      return {
        useCallback: (fn) => fn,
        useEffect: () => {},
        useRef: (value) => ({ current: value }),
        useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
      };
    }
    if (id === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: 'Fragment' };
    return { AccountingButton: () => null, inputClass: '', labelClass: '' };
  };
  const module = { exports: {} };
  new Function('module', 'exports', 'require', code)(module, module.exports, fakeRequire);
  return module.exports;
}

test('accounting prompt submit guard: required values need non-blank text, optional values always submit', () => {
  const { accountingPromptCanSubmit } = loadDialogModule();
  assert.equal(typeof accountingPromptCanSubmit, 'function');
  assert.equal(accountingPromptCanSubmit('', true), false);
  assert.equal(accountingPromptCanSubmit('   ', true), false);
  assert.equal(accountingPromptCanSubmit(null, true), false);
  assert.equal(accountingPromptCanSubmit(undefined, true), false);
  assert.equal(accountingPromptCanSubmit('1234', true), true);
  assert.equal(accountingPromptCanSubmit(' a reason ', true), true);
  assert.equal(accountingPromptCanSubmit('', false), true);
  assert.equal(accountingPromptCanSubmit(undefined, false), true);
  assert.equal(accountingPromptCanSubmit('x'), true, 'required defaults to true');
  assert.equal(accountingPromptCanSubmit(''), false, 'required defaults to true');
});

test('edited accounting surfaces and the shared dialog pass esbuild JSX transform', () => {
  for (const source of [dialog, ap, ledger, statements]) {
    const result = esbuild.transformSync(source, { loader: 'jsx', format: 'esm', target: 'es2022' });
    assert.ok(result.code.length > 0);
  }
});

test('shared dialog contract: labelled modal, password for PIN kind, Escape/cancel resolves null, latch and focus restore', () => {
  assert.equal(promptCalls(dialog).length, 0, 'dialog component must not call the native prompt');
  assert.match(dialog, /role="dialog"/);
  assert.match(dialog, /aria-modal="true"/);
  assert.match(dialog, /aria-labelledby=\{titleId\}/);
  assert.match(dialog, /htmlFor=\{inputId\}/);
  assert.match(dialog, /type=\{isPin \? 'password' : 'text'\}/);
  assert.match(dialog, /event\.key === 'Escape'/);
  assert.match(dialog, /handleCancel = useCallback\(\(\) => settle\(null\)/);
  assert.match(dialog, /submittedRef\.current = true/, 'submit latch engages on first submit');
  assert.match(dialog, /useState\(request\.initialValue \|\| ''\)/, 'field starts from the per-open initial value');
  assert.match(dialog, /key=\{request\.id\}/, 'each open remounts with a fresh field and latch');
  assert.match(dialog, /returnFocusRef/, 'focus returns to the opener on settle');
  assert.match(dialog, /inputRef\.current\?\.focus\(\)/, 'input is focused on open');
});

test('Accounts Payable: no native prompt remains; three local PIN sites use the dialog with unchanged adapter and hosted calls', () => {
  assert.equal(promptCalls(ap).length, 0);
  assert.equal(pinSites(ap).length, 4, 'bill, payment, credit-note and payment-reversal PINs');
  assert.match(ap, /useAccountingPrompt/);
  assert.match(ap, /\{promptDialog\}/);
  // Local adapter contracts preserved exactly (PIN argument position unchanged).
  assert.match(ap, /localApi\.approveInvoice\(bill\.id, pin, key\)/);
  assert.match(ap, /localApi\.postPayment\(\{[\s\S]*?\}, pin, operationKey\)/);
  assert.match(ap, /localApi\.approveCredit\(note\.id, note\.version, pin, key\)/);
  // Hosted branches preserved exactly (no PIN dialog on the hosted path).
  assert.match(ap, /accountingInvoke\('approveBill', bill\.id, key\)/);
  assert.match(ap, /accountingInvoke\('payBill', \{ \.\.\.payment, amount: Number\(payment\.amount\), operationKey \}\)/);
  assert.match(ap, /accountingInvoke\('approveCreditNote', note\.id, key\)/);
});

test('General Ledger: reversal reason and approver PINs use the dialog locally; the only native prompt left is the hosted reversal branch', () => {
  assert.equal(textSites(ledger).length, 1, 'reversal reason (local path)');
  assert.equal(pinSites(ledger).length, 2, 'reversal approver PIN and POS-order approver PIN');
  assert.equal(promptCalls(ledger).length, 1, 'only the hosted reversal-reason prompt remains');
  assert.match(ledger, /isLocalBar\?await promptText\(\{kind:'text',[^}]*\}\):window\.prompt\('Reason for reversal \(required\):'\)/);
  assert.match(ledger, /isLocalBar\?await promptText\(\{kind:'pin',[^}]*\}\):null/);
  // Local adapter contracts preserved exactly.
  assert.match(ledger, /localApis\.ledger\.reverse\(entry,reason,`reversal:\$\{entry\.id\}`,approverPin\)/);
  assert.match(ledger, /localApis\.ledger\.postOrder\(orderId\.trim\(\),`pos-order:\$\{orderId\.trim\(\)\}`,approverPin\)/);
  // Hosted branches preserved exactly.
  assert.match(ledger, /accountingInvoke\('reverseJournal',\{entryId:entry\.id,reason,operationKey\}\)/);
  assert.match(ledger, /accountingInvoke\('postPosOrder',orderId\.trim\(\)\)/);
  assert.match(ledger, /\{promptDialog\}/);
});

test('Balance Sheet: close/reopen PINs and reopen reason use the dialog locally; the only native prompt left is the hosted reopen branch', () => {
  assert.equal(pinSites(statements).length, 2, 'close PIN and reopen PIN');
  assert.equal(textSites(statements).length, 1, 'reopen reason (local path)');
  assert.equal(promptCalls(statements).length, 1, 'only the hosted reopen-reason prompt remains');
  assert.match(statements, /local\.isLocalBar\?await promptText\(\{kind:'text',[^}]*\}\):window\.prompt\('Reason for reopening this accounting period:'\)/);
  // Local adapter contracts preserved exactly.
  assert.match(statements, /localApi\.closePeriod\(closeMonth,periodClose\.version,hash,pin\)/);
  assert.match(statements, /localApi\.reopenPeriod\(closeMonth,periodClose\.version,reason\.trim\(\),pin\)/);
  // Hosted branches preserved exactly.
  assert.match(statements, /accountingInvoke\('approvePeriodClose',periodClose\.id\)/);
  assert.match(statements, /accountingInvoke\('reopenPeriodClose',periodClose\.id,reason\.trim\(\)\)/);
  assert.match(statements, /\{promptDialog\}/);
});

test('Tax, Bank Reconciliation and Payroll prompts are hosted-only: local components contain none and hosted code is untouched', () => {
  const section = (source, startMarker, endMarker) => {
    const start = source.indexOf(startMarker);
    assert.notEqual(start, -1, `${startMarker} must exist`);
    const end = endMarker ? source.indexOf(endMarker, start) : source.length;
    assert.notEqual(end, -1, `${endMarker} must exist after ${startMarker}`);
    return source.slice(start, end);
  };

  // TaxReturns: amend/file prompts live only in HostedRestaurantTaxReturns;
  // the default export renders LocalBarTaxReturns for a local Bar, which has none.
  assert.equal(promptCalls(section(tax, 'function LocalBarTaxReturns', 'export default')).length, 0);
  assert.equal(promptCalls(section(tax, 'function HostedRestaurantTaxReturns', 'function LocalBarTaxReturns')).length, 3);
  assert.match(tax, /user\?\.localAuthority===true\?<LocalBarTaxReturns\/>:<HostedRestaurantTaxReturns\/>/);

  // BankReconciliation: prompts live only in HostedRestaurantBankReconciliation.
  assert.equal(promptCalls(section(bank, 'function LocalBarBankReconciliation', 'export default')).length, 0);
  assert.equal(promptCalls(section(bank, 'function HostedRestaurantBankReconciliation', 'function LocalBarBankReconciliation')).length, 3);
  assert.match(bank, /user\?\.localAuthority===true\?<LocalBarBankReconciliation\/>:<HostedRestaurantBankReconciliation\/>/);

  // Payroll: export/settle/reconcile prompts live only in CloudRestaurantPayroll;
  // LocalBarPayroll already uses inline PIN and export-reason fields.
  assert.equal(promptCalls(section(payroll, 'function LocalBarPayroll', 'function CloudRestaurantPayroll')).length, 0);
  assert.equal(promptCalls(section(payroll, 'function CloudRestaurantPayroll', 'export default')).length, 3);
  assert.match(payroll, /<LocalBarPayroll\/>:<CloudRestaurantPayroll\/>/);
});
