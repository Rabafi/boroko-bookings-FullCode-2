# Invoice summary correction — 12 November 2026

The Hillsview invoice-loading investigation found that the deployed
`get_invoice_summary(uuid,uuid)` could not plan its legacy event branch:
`42703: column leb.booking_id does not exist`. This was reproduced against both
the linked production project `oicgpknsmtvcsjacymum` and guarded disposable project
`repsrmlomedqrmrdsbga`, at migration head `20261112090000` (520 records).

`legacy_event_bookings` selects `b.*`, which exposes the booking primary key as
`id`. Forward migration `20261112100000_invoice_summary_legacy_room_count.sql`
changes the single count expression to `count(leb.id)::integer as room_count`.
It patches the current definition rather than replacing it with an older copy.
The deployed function was compared before and after: this is the only change.
Existing security, tenancy checks, return columns and active-payment filtering
are preserved. No business records or payments are mutated by this migration.

## Verification and deployment

- Executed the actual corrected RPC with a rollback-only desktop session in the
  guarded disposable project; a valid manager could read, while invalid sessions
  and another lodge were rejected.
- Extended the existing `tests/lodge-event-payment-void-disposable.mjs` with a
  legacy-event summary assertion: one linked room, one active receipt after a
  synthetic void, P2,000 paid. Ran that existing rollback-only runner successfully.
- Applied and read back both invoice migrations on disposable, then production.
  Production has 522 migration records, with head `20261112110000`.
- Executed the deployed projection through administrative read-only queries and
  matched the invoice count, invoiced total, collected total and known balance
  against the post-reload desktop screenshot. This is query/data validation, not
  proof of signed-in client acceptance.
- No installer or app build was produced for this SQL-only correction. No Bar
  manual update is required because this affects the Lodge invoice reader only.

## Suspected missing invoices

Both bookings and stored invoice rows exist in Hillsview:

| Invoice | Booking ID | Receipt amount |
|---|---|---:|
| INV-2026-0252 | 3fc6247f-f873-4c34-a4f8-1826112094fa | P500 |
| INV-2026-0255 | dc933611-2016-48b8-b28d-21f859c1632c | P400 |

Both numbers are included in the legacy event projection for Doofy event
`3f591487-99d1-40f5-9e91-74886c68107d`. That row contains all 11 child invoice
numbers, INV-2026-0252 through INV-2026-0262, with P4,750 total, P2,900 paid and
three receipts. The original P2,000/P500/P400 receipts remain non-voided.

This establishes that these two stored invoices and their receipts are present.
It does not establish which two rows the user expected to see separately before
the reload or certify the current invoice reconciliation.

## Balance projection parity and reconciliation boundary

Forward migration `20261112110000_invoice_summary_balance_parity.sql` was applied
to the guarded disposable project and production. Its grouped reconciliation
replacement had a mismatched scope-list order: the guard matched the deployed
expression but the replacement did not, while the migration still counted it as
changed. Read-only production inspection confirmed that no-op. Forward migration
`20261112130000_invoice_summary_reconciliation_predicates.sql` then replaced the
exact deployed expression once and verified the result on disposable before
promotion. Production history now contains 523 records through `20261112130000`.
The current projection marks unresolved event balances null and clamps ordinary
projected balances to zero or above.

The latest deployed readback returns 222 rows, P143,050 base invoice total plus
P2,440 charges (P145,490 combined), P140,540 in raw recorded payments, P5,600 in
known balances, zero negative balances, and two unresolved event rows:

- Doofy event `3f591487-99d1-40f5-9e91-74886c68107d`: 11 linked invoices,
  P4,750 total, P2,900 paid, balance withheld pending receipt/group allocation.
- Mr Montsheng event `bce01d80-822b-4ba1-ab8c-88d4b87b32f6`: P0 event total,
  P2,500 event payment, balance withheld pending reconciliation.

The P140,540 production amount includes P5,400 recorded against those two
unresolved event rows. The current invoice UI change excludes those from verified
collections: P135,140 remains verified and P5,400 is shown under review. This is
a presentation split of the existing recorded amount; no receipt ledger entries
were changed. The renderer typecheck passed after this UI change.

The earlier post-reload screenshot showed 222 invoices, P143,050 base invoiced,
P138,540 raw collected and P7,600 outstanding. Its P138,540 is the raw
recorded-payment amount, not verified collections; current source separates the
unresolved P5,400 and shows P135,140 verified plus P5,400 under review. The
latest readback is P2,000 higher in raw payments and P2,000 lower in known
outstanding than that screenshot, reflecting intervening payment data. The
server flags two unresolved event rows while the screenshot showed one attention
item. The attention card now follows the filtered invoice list.

The screenshot also retained “3 critical errors — TypeError: fetch failed” after
invoice rows loaded. Read-only session metadata showed the newest 15 Hillsview
desktop sessions remained unrevoked and unexpired with 60-day expiry. The newest
saved critical-errors entry was an access-denied financial refresh warning; the
fetch-failed toast entries were persisted history, not evidence of current
session revocation. A focused renderer reproduction confirmed a stale startup
restore callback could clear a newer login. The startup restore now ignores stale
callbacks, and validation/restore IPC exceptions are no longer converted to a
null result that looks like confirmed sign-out. This reproducer establishes a
real race but does not prove it caused the original screenshot. Main-process auth
changes still need the user's rebuilt `dist` and restart for installed-app
verification. A reload restored the full list, including the P500 and P400 invoices;
production readback confirms these rows are stored. Do not infer the exact
transient cause from reload recovery alone.

Doofy's identity/group and receipt allocation repair remains pending. No booking,
customer or receipt data was modified, and none of the P2,000/P500/P400 receipts
should be voided or reassigned without reconciliation evidence. Production query
readback is not proof of authenticated acceptance in the user's installed app.

Local operational evidence is saved in
`.tmp/invoice-summary-fix-production-readback-20261112.json`,
`.tmp/invoice-summary-parity-production-readback-20261112.json`, and the per-project
`.tmp/invoice-summary-fix-*-applied.json` files. These local files are supplementary;
the migrations and this note preserve the durable result.
