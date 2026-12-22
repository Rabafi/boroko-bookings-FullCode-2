# Local accounting exact-amount qualification

The local AP invoice and credit draft adapters calculate quantity, price and tax with integer decimal arithmetic. PostgreSQL rounding is applied to each line subtotal and then to its tax. Draft invoices are excluded from payable and due summaries. Bank candidate matching and budget actuals use exact cents for intermediate ledger sums.

Migration 0279 checks credit-note line arithmetic and active expense or asset accounts on new writes. Submission and approval also verify the stored line totals and accounts. Existing posted records are left untouched. An inconsistent draft needs correction before it can be promoted. Exact operation replay continues to return its original receipt.

Focused fixture coverage is in `tests/bar-local/bar-local-ap-api.test.mjs`, `bar-local-bank-reconciliation-api.test.mjs`, `bar-local-budgets-api.test.mjs` and `services/bar-local/tests/db-credit-note-exact-lines.test.mjs`. The existing `db-accounting-extended.test.mjs` passed its six tests on an isolated local cluster with 0279. The combined run also found a duplicate identifier in the new test fixture, which was corrected before the focused approval rerun. See the adjacent `db-credit-note-complete.log` for that final run.

These results establish local fixture behavior. They do not establish packaged, staged, deployed or live financial qualification. No customer data or real financial actions were used.
