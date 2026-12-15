# Independent Lodge duplicate-receipt review — 11 November 2026

Reviewed commit `a7a771f3` and the disposable database catalog while Luna's continuation was active. This is a checkpoint, not acceptance of subsequent edits. No application edits, production mutations, commits, pushes, or releases were performed by this reviewer.

## Verified

- `npm.cmd run test:lodge-event-invoice-model`: 11/11 pass.
- `npm.cmd run test:lodge-event-durable-intents`: 6/6 pass. These use local journals and mocked RPC responses; they do not establish PostgreSQL authorization or concurrency behavior.
- The committed cash-neutral correction retains receipt rows and records explicit void metadata. The existing rollback fixture passes its correction assertions before the additional failing report assertion below.
- Disposable target `repsrmlomedqrmrdsbga` was checked through its server-side marker: `LUNA-REMEDIATION-DISPOSABLE-v1`, database `postgres`, environment `disposable`, `allow_mutation=true`, exact project ref. The same guard was repeated inside the synthetic transaction.

## Release-blocking findings sent to Luna

1. **Voided receipts remain in outstanding balances.** The applied `get_outstanding_balance_report` reads last-payment metadata from `payment_reporting_active`, but computes `net_paid` through `LEFT JOIN public.payments`. Migration `20261111040000` rewrites `FROM` clauses only. A synthetic booking with total P500 and a duplicate P500 receipt was corrected to `bookings.amount_paid=0`; the report then failed to return the expected P500 balance. The added assertion raised `REGRESSION: voided P500 booking has paid=0, but outstanding report does not return its P500 balance`. The transaction rolled back. Other catalog functions retaining raw joins include `get_manager_dashboard_snapshot`, `get_starter_basic_report`, `get_financial_reconciliation_v1`, and `run_financial_reconciliation_snapshot`.
2. **Later operations can count the duplicate again.** Current disposable `reschedule_booking`, `apply_customer_credit_to_booking`, and `reverse_customer_credit_entry` derive paid totals from unfiltered `public.payments`. Their sums include voided rows. They need active-ledger semantics and post-void behavioral coverage, including the applicable atomicity and concurrency checks.
3. **Direct desktop financial reads remain unfiltered.** `src/main/domains/reports.js` reads `payments` at lines 227 and 456 without excluding voided rows. SQL function rewrites do not change these daily collection and revenue consumers. History should retain voided records, while money totals must exclude them. Also review event details, identity-repair payment aggregates, and backup/recovery consumers rather than globally replacing history queries.

## Production read-only confirmation

Production `oicgpknsmtvcsjacymum` has 507 migration records, latest `20261021090000`, and no Lodge migration versions at or after `20261106010000`. Both the identity-repair and duplicate-void RPCs, and the `payments.voided_at` column, are absent.

Doofy's scoped event still has `customer_id=null`, event `total_amount=0`, and event `amount_paid=2000`. The three known original payment rows still exist and sum to P2,900. This is the unrepaired ledger sum, **not** confirmation of P2,900 received: the client confirmed that P500 and P400 duplicate the original P2,000 deposit. No agreed final charge or balance is asserted.

The review does not establish a signed/published installer. Luna reported installer packaging blocked by native dependency rebuild/toolchain issues, SQL lint authentication blocked, and Git push previously rejected by automatic trust review. Production deployment, the scoped customer repair, installed acceptance, and publication remain unfinished.

No Bar workflow was changed by this review; no Bar manual update is required.

## Follow-up: commits dc94048f and 66aac055

The specific financial reader defects above are closed by the later source and disposable migrations. Independent revalidation after those commits found:

- Invoice model 11/11, durable event intents 6/6, Starter backup 28/28, Starter recovery 43/43: **88/88 passed**, no skips. Main and renderer typechecks also passed.
- The disposable server marker still matches the explicitly approved target. Its migration history contains **517 versions**, latest `20261111080000`.
- The updated rollback fixture was rerun independently with an additional server-marker assertion inside the same transaction. It passed, including the previously failing outstanding-balance assertion and event identity/group repair. All synthetic writes rolled back.
- Current catalog review confirms the previously identified outstanding-balance, dashboard, basic report, reconciliation and reschedule/customer-credit aggregation paths use the active-payment projection. Remaining raw reads were reviewed as history, idempotency, guarded correction, or the explicitly unsupported recovery path; a comment mentioning payments is not an executable raw read.
- Desktop and PWA direct collection queries now filter `voided_at IS NULL`. Backup reconstruction excludes voided receipts while retaining their metadata. The application blocks server recovery of packages containing voided receipts because the database recovery contract cannot preserve that state.

This closes the reproduced P500 outstanding-report defect. It does not establish complete release qualification: the disposable fixture checks recalculation function definitions rather than invoking reschedule/credit after a void, and uses an administrative session with application actor context rather than independent authenticated two-lodge authorization or simultaneous transaction tests. Those behavioral gates remain unproven by this fixture. This reviewer did not rerun the production builds or installer packaging.

Fresh production read-only checks still show **507 versions**, latest `20261021090000`, no payment void column, and Doofy's event customer unset with event paid P2,000 and total zero. Customer repair, production deployment/lint, push, installer qualification and publication remain unfinished. Luna's completion message accurately distinguishes source/disposable progress from those remaining steps. No new production writes or product changes were made by this follow-up review.

## Additional Events & Venues workflow review

The user requested a broader workflow review after reporting the edit authentication error and asking for mandatory event pricing. A new disposable rollback reproduction exposed a separate price-edit defect in the current candidate:

- `Conference.openEdit` hydrates the base fee input from `event.total_amount`, which includes extras. `handleSave` sends that value back as `total_amount`; `update_event_booking` treats it as the base-fee line. Synthetic base P500 + extra P100 produced total P600. Changing only the event name and echoing the displayed P600 through the update RPC increased the total to P700. The assertion raised `EDIT_PRICE_REGRESSION: before 600.00, after 700.00, only event name changed and displayed total echoed`. The exact disposable server marker was checked in the transaction; all writes rolled back. This is a newly reproduced financial blocker, not a reopening of the now-fixed void-report defect.

Further source findings sent to Luna:

- Cancellation catches any error, attempts the older conference deletion path, and suppresses its error. A failed cancellation must remain a visible failed cancellation, with no fallback deletion.
- The edit form resubmits selected resources; the update RPC rejects any nonempty resource array, including unchanged selections. Ordinary non-assignment edits can therefore fail for a configured venue.
- Event cards and payment dialogs derive totals from the parent event and call the event-only payment contract rather than the consolidated event/rooms invoice contract. Their displayed balance and allowed collection must agree with Invoices and Collection Queue.
- Event payment-history rendering does not label `voided_at` receipts despite their metadata now being available.
- The availability helper returns `available:true` offline. Unchecked availability must be disclosed as unknown/pending; confirmed allocation remains server-authoritative.

Search/pagination and calendar improvements are useful follow-up work, rather than justification to delay the critical client repair. This review changed evidence only; no new application or production edits were performed.
