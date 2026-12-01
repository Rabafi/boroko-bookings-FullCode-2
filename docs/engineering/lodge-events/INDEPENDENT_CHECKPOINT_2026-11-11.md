# Independent Lodge invoice checkpoint — 11 November 2026

Scope: verify the posted continuation; review only. No hosted connection, SQL, customer repair, product edit, installer, release, commit or push was performed by this reviewer.

## Result

PARTIAL / not release-ready. The posted limitations agree with the inspected source and recorded project state. No new database acceptance or completed customer repair is established.

- Independently executed `npm.cmd run test:lodge-event-invoice-model`: **9/9 pass**, no skips.
- Independently executed `npm.cmd run test:lodge-event-durable-intents`: **6/6 pass**, no skips. These exercise temporary local journals and mocked RPC responses, not PostgreSQL execution.
- Baseline schema `supabase/migrations/20260526101632_baseline_20260526_remote_schema.sql:15898` defines payments; constraints at lines 15911 and 15913 reject zero amounts and list deposit/payment/refund/retention_fee. Baseline source is not proof of the current linked schema.
- `src/main/domains/reports.js:456` reads payments directly. Lines 488–492 add signed amounts to total collections and classify negative amounts as refunds. Therefore a bare negative correction would affect cash/refund reporting. A cash-neutral correction needs explicit linked correction semantics and consistent treatment in every affected consumer.
- Draft migration `supabase/migrations/20261106010000_lodge_event_group_invoices_and_names.sql:1297` reads original event/room payment rows directly for invoice ledger presentation. The existing draft does not establish an accepted duplicate-receipt correction contract.
- `PROJECT_STATE.md:5057` onward records the 11 November startup failure and remaining gaps. The inspected startup diagnostic calls `client.connect()` and then closes, without an application SQL query. This supports its limited connection-only purpose; it does **not** independently prove the historical EACCES execution or that no other actor changed production. No independently retained execution transcript was established in this review. Production state and the customer's ledger remain UNVERIFIED here.

## Remaining sequence

1. Restore guarded disposable connectivity with verified target identity and TLS; compile/apply the candidate there and run tenant, authorization, concurrency, replay and rollback tests.
2. Implement and test a linked, audited, atomic, idempotent cash-neutral correction for duplicate receipts, preserving original references and excluding artificial refund/cash-out effects across event totals, invoices, reports and applicable accounting consumers.
3. Read the customer's authoritative ledger, membership and agreed charges; prepare a scoped dry run and apply only a verified correction under the existing authorized repair scope. Confirm readback, invoice/report consistency and installed operator acceptance before release.

The user's confirmed duplicate-receipt meaning must not be confused with the still-unverified agreed charges or final balance. No new test result here authorizes a customer mutation. This Lodge review does not replace or alter the separate hourly Bar monitor. No Bar manual update required: no Bar workflow was changed.
