# Lodge events, customer names and consolidated invoices: implementation handoff

Prepared: 6 November 2026, Africa/Gaborone.

Status: implementation prompt and read-only investigation only. No application, migration, booking, customer, invoice or payment changes were made for this handoff. Another model is to implement this work.

## Copy-ready implementation instruction

Implement the work in this document in the existing repository. Read AGENTS.md, PROJECT_STATE.md and docs/ARCHITECTURE.md first; read docs/SHIP_READY_RUNBOOK.md before any release/deployment. Preserve unrelated worktree changes, especially the active local Bar and Accounting work. Revalidate this dated evidence before mutation. Treat implementation, disposable database verification, linked migration deployment, historical repair and installed-app acceptance as separate states; report each accurately.

The user wants:

1. Bookings -> Event / Group to navigate to Events & Venues and immediately open its create-booking dialog.
2. Events & Venues to inherit the reliable qualities of the old whole-lodge flow, especially a single consolidated whole-lodge reservation/invoice, correct room count, daily rate, deposit, conflict protection and retry recovery.
3. Multi-room and all-room bookings to have ONE customer-facing invoice per reservation/group, not a separate payable invoice for every room.
4. Named customers to appear correctly in Bookings, invoices, receipts and Collection Queue; investigate and repair the Hillsview records identified below.
5. Doofy Mokoka's Hillsview booking and existing deposit to be visible and correctly reconciled in a single invoice and, if an authoritative amount remains due, Collection Queue.

Do not expose the separate Hotel Venue Management page in the Lodge sidebar as a substitute for this work. Do not move ordinary multi-room accommodation bookings into Events & Venues merely because they contain several rooms.

## Verified live evidence

Read-only PostgreSQL transactions were run against the repository-linked Supabase project `oicgpknsmtvcsjacymum` on 6 November 2026, before 11:58 Africa/Gaborone. Queries used the linked project/pooler configuration and selected business records only. No production writes were performed. Dates below are PostgreSQL date text, avoiding UTC-midnight conversion artifacts.

### Hillsview identity and missing names

- Settings name: **The Hills View Lodge PTY LTD**. Exact search for `hillsview` does not match this spaced spelling; use its verified lodge ID.
- Lodge ID: `938f5dfc-0a15-4cda-b24b-3ae04c54d0f3`.
- 246 accommodation booking rows were observed. All had an invoice number or matching invoice record in the inspected join.
- 12 bookings had null `customer_id` and no joined customer name. None of the non-null customer IDs in that inspection was an orphan.
- All 12 unnamed bookings have explicit event relationships: 11 belong to Doofy Mokoka, and one is the exclusive booking for Mr Montsheng. This supports repairing their ownership through those relationships, rather than matching unrelated guests by date or name.
- Some booking rows also have a `customer_name` snapshot column. Its presence must not be ignored or overwritten by an empty join/cache result, but a snapshot alone does not establish customer identity.

### Doofy Mokoka: exact case to reproduce

- Event ID: `3f591487-99d1-40f5-9e91-74886c68107d`.
- `event_name` and `client_name`: **Doofy Mokoka**.
- `customer_id`: null. No matching customer row was found by Doofy/Mokoka or broader Doo/Moko name searches.
- Event scope: `venue_with_rooms`, NOT `exclusive_lodge`.
- Event date: **2026-11-05**, 08:00-14:00. Linked room stays: **2026-11-05 to 2026-11-06**.
- Event status: `reserved`; payment status: `partial`.
- Event financial fields: `total_amount = 0.00`, `amount_paid = 2000`, `deposit_paid = 2000`, `balance_due = 0`.
- No active event line items or event resources were found. Do not invent an event base price or replace the zero with an assumed amount.
- 11 linked room bookings, all without customer IDs or customer-name snapshots, all `confirmed`, all without `booking_invoice_group_lines` membership.
- Individual invoices: **INV-2026-0252 through INV-2026-0262**.
- Sum of linked accommodation amounts: **P4,750**; accommodation paid fields total **P900**; room charges total **P0**.
- The lodge currently has **12 rooms**, all non-maintenance. The event links to **11 rooms**. The user's recollection is "all rooms"; do not silently add a twelfth room or convert the historical record into an exclusive reservation. Determine the originally agreed scope from authoritative evidence and existing occupancy before any availability-changing repair.

Existing payment ledger rows:

| Payment ID | Association | Amount | Type | Recorded time UTC |
|---|---|---:|---|---|
| `68c618b7-b53a-4cca-9457-2ef7d771b1dc` | Doofy event, no booking ID | P2,000 | deposit | 2026-11-05 08:18:14.763111 |
| `97853c6f-7f22-4a5b-a2c8-64e3254ce6ee` | Room 1 booking `3fc6247f-f873-4c34-a4f8-1826112094fa` | P500 | payment | 2026-11-06 08:31:08.794918 |
| `1b397a8f-573a-4de5-bfb3-9b5734124927` | Room 4 booking `dc933611-2016-48b8-b28d-21f859c1632c` | P400 | payment | 2026-11-06 08:31:32.8993 |

The P2,000 deposit exists; this is not evidence of a lost payment. Investigate whether the later P900 represents additional receipts or allocation/re-entry of the original deposit before asserting a final consolidated balance. P1,850 would be the arithmetic remainder only if P4,750 is the complete agreed charge and all three receipts are independent valid payments; it is NOT an approved balance or repair instruction. If payment evidence is ambiguous, retain it, surface the reconciliation issue and stop only that dependent monetary repair.

### Other unnamed event booking

- Event: **Mr Montsheng**, ID `bce01d80-822b-4ba1-ab8c-88d4b87b32f6`, `exclusive_lodge`, customer ID null.
- Linked exclusive booking: `fcddfc11-e64b-4ebc-bd0e-4ad0970fa9c5`, invoice **INV-2026-0231**, stay **2026-12-17 to 2026-12-26**.
- Event total observed zero and event paid/deposit P2,500; accommodation total and paid zero. Investigate with the same safeguards; no guessed price or duplicated deposit.

## Confirmed source causes and implementation entry points

1. `src/renderer/src/components/Bookings.jsx`: `openEventModal`, `handleEventSave`, the Event / Group button and old modal. It calls `window.api.bookings.createEvent`.
2. `src/main/domains/bookings.js`: `createEventBooking` implements the existing exclusive accommodation path through `create_booking_record`, uses stable intent/group IDs and `[GROUP:...]` / `[ROOMS:N]`, and creates/finds a customer before creating the booking. Trace its authoritative receipt validation and offline queue-first behavior before reusing/replacing it.
3. `src/renderer/src/components/Conference.jsx`: actual Events & Venues page at `/conference`. It supports all three scopes. It currently has no customer selector/create/link step; `handleSave` supplies event/client text without a customer ID. It also overwrites `event_name` with `client_name`. Separate event/group title from customer/contact identity.
4. `src/main/domains/events.js`: event creation defaults customer ID to null. The update adapter omits room dates, room IDs and resources despite the form capturing them. Creation and payment retry IDs need end-to-end stable intent handling. The renderer currently creates a new timestamp payment key on each submit.
5. `src/main/domains/bookings.js`: `_getAllBookings` live projection gets names only from `customers(name, phone, email)` and omits the booking-name snapshot from `BOOKING_LIST_SELECT`. Its offline projection overwrites existing names with `customer?.name`, including undefined when the separate customer cache is incomplete.
6. `src/main/domains/bookings.js`: `getBookingInvoices` already consolidates regular multi-room accommodation using `booking_invoice_groups` / `booking_invoice_group_lines` and old exclusive `[GROUP:...]` metadata. Doofy's event-linked room bookings have neither that invoice group nor exclusive-event grouping, so they remain separate unnamed invoice entries.
7. `src/renderer/src/components/BookingInvoices.jsx`: named invoice views fall back to `Walk-in Guest` when `customer_name` is empty. `loadInvoices` separately appends conference rows ONLY when event total > 0 and event deposit < total. This excludes Doofy's zero-total event, and also omits settled event invoices. The event and room invoice paths are not a unified financial projection.
8. `collectionQueue` in that page starts from `filteredInvoices`, excludes cancelled/nonpositive balances and silently truncates to four entries. A missing name breaks customer-name search, and filters/preview size can hide otherwise valid outstanding invoices.
9. `src/preload/index.js`, `src/main/index.js`, `src/main/database.js`, `src/renderer/src/types/desktop-api.js` and related IPC contracts carry the affected APIs. Trace actual definitions; preserve capability and tenant checks.
10. `manager-pwa/src/lib/api.js::listInvoices` uses `get_invoice_summary` and a fallback read. Audit group/event compatibility in both paths and PWA ledger navigation. `manager-pwa/src/pages/Invoices.jsx` must show the same customer-facing identity and totals without adding offline financial authority.
11. Check desktop sync/mesh, public multi-room/full-lodge booking, quotation conversion, reports, refunds, payment history, POS event/booking folio charges, and any Legacy caller using changed contracts. Cloud financial authority remains Supabase. Do not apply local-Bar exceptions to Lodge.

Relevant migrations to read in order and compare with the current linked definitions:

- `20260618180000_event_lodge_quotations.sql`
- `20260620180000_events_venues_foundation.sql`
- `20260620213000_events_venues_financial_repairs.sql`
- `20260621170000_customer_credit_event_reschedule_repairs.sql`
- `20260626120000_harden_event_booking_parent_id.sql`
- `20260626123000_fix_event_booking_id_after_idempotency_miss.sql`
- `20260714243000_events_venues_depth.sql` and later settlement repairs
- `20260904090000_verified_booking_contracts.sql`
- `20261005050000_luna_booking_public_group_envelopes.sql`
- `20261005070000_luna_exclusive_booking_intent_envelope.sql`
- `20261005090000_luna_multi_room_quotation_atomicity.sql`
- Later migrations superseding these and current `get_invoice_summary`/payment/refund implementations.

Do not assume migration files prove deployment. The inspected live `create_event_booking` exists and its definition does not mention `booking_invoice_groups`; record/recheck the actual current contracts before changing them.

## Implementation sequence and required behavior

### 1. Establish one authoritative customer-facing invoice model

Write down the ownership and financial mapping before editing: reservation/group ID, customer ID, event ID if applicable, child booking IDs, customer-facing invoice ID, charge ownership, payment ownership, allocation relationships and refund boundary. Reuse existing group-invoice contracts where appropriate. Avoid building a competing browser-only financial model.

- Ordinary multi-room stays retain separate operational room records and one group invoice with itemized room lines.
- New exclusive-lodge events retain the single exclusive accommodation reservation, correct room-count snapshot and whole-lodge conflict protection, plus the event parent for planning. Do not multiply the whole-lodge price by number of rooms.
- Events with selected rooms retain room-level occupancy/history but produce one customer-facing invoice combining their included accommodation and applicable event charges exactly once. Room-only charges remain visible as line items; determine whether an event/base price includes or adds to accommodation before summing it.
- Selecting all currently available rooms does not implicitly confer exclusive use of the property/facilities. Scope must be explicit.
- Each payment ledger entry contributes once, through a server-authoritative allocation/projection. Never copy an event deposit into each room or count both an allocation and its source receipt.
- Collection, cancellation, refunds, credit transfer, POS additions and later room amendments must remain atomic, audited and scope checked. Use stable invoice/group identities for navigation; do not collect a group through an arbitrary representative child's balance.
- Preserve existing invoice numbers, receipt IDs and delivery/audit history. Retain historical child invoice references internally, but suppress their independent payable presentation when represented by the group invoice. Do not delete or renumber issued financial history.
- Do not merge unrelated stays because they share customer/date. Group only by explicit reservation membership or reviewed historical mapping.

### 2. Unify the event entry point

- Replace the Bookings Event / Group modal entry with navigation to `/conference` carrying a one-shot create intent and `exclusive_lodge` preset. Check feature/capability access before offering the action and keep server enforcement.
- Consume the navigation intent once. Back navigation, refresh, re-render or returning from payment must not open repeated dialogs or submit records.
- Keep direct Events & Venues creation available for venue-only and venue-with-rooms scopes.
- Carry over customer/contact identity, check-in/out, daily lodge rate, nights/total preview, deposit method, room-count display, conflict guidance, confirmation, and safe retry recovery.
- Give event dates/times and accommodation dates clear separate meanings, with local-date handling and valid ranges.
- Extend event room/resource edits atomically or make unsupported edits explicitly unavailable with a safe recovery path; never silently ignore submitted assignments.
- Remove the obsolete modal only once all supported callers/quotation/public/offline compatibility paths are accounted for.

### 3. Fix names at creation, read and historical-data levels

- Select an existing scoped customer or create/link one through the authoritative contract for a new named reservation. Do not identify a person solely by a non-unique display name.
- Store/link the customer consistently on event, accommodation and invoice group records, with cross-lodge rejection.
- Resolve display names from verified linked customer, appropriate persisted name snapshot and explicit parent-event relationships as applicable. Preserve existing nonblank names when a joined/cached customer row is absent; trim blanks. Keep actual missing identity visible and actionable instead of relabelling it as a legitimate walk-in.
- Cover Bookings, invoice search/cards/detail, PDFs/print/email, receipts, PWA and Collection Queue. Financial document snapshots/history need an explicit policy; do not silently rewrite already issued documents.
- Produce an exact scoped before/after repair manifest for Hillsview's 12 records using the explicit event links above. Link/create verified customers and group records idempotently via controlled server-side repair; preserve all booking/ledger IDs and unrelated fields. Recheck for a concurrently created customer first. Do not run a global name/date-based backfill.

### 4. Repair invoice visibility and Collection Queue

- Build invoices from the unified authoritative projection; include open AND settled event/group invoices. Do not hide a real deposit-bearing reservation because the event-only amount is zero.
- Show one invoice/queue entry per reservation group and enable search by customer, event/group name, consolidated invoice number and retained historical references.
- State the Collection Queue's eligible count and filters. Provide a complete/paginated view or an explicit "View all" path; a four-card preview must not masquerade as the full queue.
- Include Doofy if the reconciled authoritative balance is positive. If settled, show the settled invoice and ledger, with no collection action. If unresolved, show an actionable reconciliation state instead of disappearing or enabling unsafe collection.
- Refresh selected invoice and queue consistently after payment, sync, grouping and identity repair. Show pending/stale/failed state honestly.

### 5. Reconcile Hillsview historical financial records safely

- Requery the exact lodge/event/booking/payment IDs above in a read-only preflight. Record the whole group membership, agreed charges, existing invoice/group relationships, ledger receipts, allocations, refunds and audit evidence.
- Investigate the P2,000 event receipt and P500/P400 room receipts. Preserve all originals. A discrepancy requires an explicit audited reconciliation/allocation contract, not direct edits to `amount_paid`/`payment_status` or a replacement receipt.
- Establish Doofy's one invoice across the 11 proven linked rooms and event, with correct customer identity and payment history. Resolve the "all rooms" versus 11-of-12 discrepancy before any scope expansion, without holding unrelated identity/invoice presentation fixes hostage.
- Investigate Mr Montsheng's zero event/accommodation price with a P2,500 deposit separately; do not derive an agreed charge from the deposit.
- Prepare and test deterministic, lodge-scoped, idempotent repair operations with exact target/version preconditions, audit before/after context, dry-run output and verified conservation totals. Use locks for affected rows. Refuse unexpected membership, cross-lodge IDs or changed financial evidence; never silently skip a partial repair.
- Preserve the number and total of cash receipts/refunds, room occupancy and financial history unless a specifically evidenced audited correction is required. Repair reruns must have zero additional effect.
- Keep production repair distinct from automated fixtures. Do not test by creating/deleting real customer trades. Follow existing deployment policy and report unresolved evidence or approval blockers precisely.

### 6. Preserve retries, offline queues and old callers

- Persist an intent ID and exact payload before sending creation/payment/allocation/refund commands. Unknown outcomes retry the same ID; changed payload under a committed key is rejected.
- Preserve compatibility with pending `create_booking_record`, `create_event_booking`, `create_multi_room_booking` and customer/deposit dependencies, plus existing Legacy/mesh queue formats where applicable.
- New offline operations replay the same atomic RPC as online; parent IDs/child mappings survive restart. Show pending estimates separately from confirmed totals; do not fabricate authoritative financial status.
- Prevent duplicate effects under concurrent two-device creation/collection, retry and process restart. Enforce actor capability, lodge and outlet scope on the server, including repairs and read projections.

## Regression and acceptance requirements

Use focused behavioral tests, disposable SQL integration and affected builds; source regex assertions alone are not proof of monetary correctness.

- Navigation opens the create dialog once with Entire Lodge preset; direct create, Back/refresh and unauthorised access behave correctly.
- Entire Lodge produces one event, one exclusive reservation and one customer-facing invoice with correct room count/rate/nights/deposit. Existing occupancy and concurrent reservations are rejected atomically.
- Ordinary two-/multi-room stay and event-with-rooms each produce one invoice; child room detail remains operational and no duplicate receivable/revenue/payment is counted.
- Named customer, blank strings, missing joined customer, incomplete offline cache, persisted snapshot and parent-event fallback all show the correct name or a truthful unresolved state; no cross-lodge leakage.
- Reproduce Doofy using synthetic identifiers: 11 room lines totaling 4,750, zero event-only amount, event deposit 2,000, child receipts 500/400 and missing customer/group links. Assert grouping and receipt preservation. Test independent-receipt and allocation/duplicate-evidence cases separately; do not bake an unverified live balance into the implementation.
- Cover the Mr Montsheng exclusive shape and a zero-price deposit-bearing event. Both remain visible with actionable reconciliation where needed.
- Settled, partially paid, unpaid, cancelled/refunded, credited and unresolved invoices remain consistent across list/detail/print/ledger/search. More than four outstanding groups remain discoverable. Active filters have explicit effect.
- Same-intent retry, changed-payload reuse, ambiguous timeout, crash/restart, offline parent dependency and concurrent collection cannot duplicate receipt/allocation/invoice effects.
- Historical repair is idempotent and scope/version checked; old issued invoices remain traceable and child invoices are not presented as additional payable obligations.
- Reports, customer credit, POS event/booking folio charges, public multi-room booking, quotation conversion and PWA invoice/ledger projections retain compatible totals and authorisation.

Existing checks (read package.json again before invoking):

- `npm.cmd test`
- `npm.cmd run test:financial-integrity`
- `npm.cmd run test:offline-queue-critical`
- `npm.cmd run test:mesh-multi-room`
- `npm.cmd run test:luna-sql-source-contracts`
- `npm.cmd run test:booking-create-idempotency-sql` (requires safe disposable setup)
- `npm.cmd run test:queue-replay-authority`
- `npm.cmd run typecheck:main`, `npm.cmd run typecheck:renderer`, `npm.cmd run typecheck:preload`
- `npm.cmd run build` for Lodge; affected PWA/public tests/builds and other product checks according to the actual contracts changed.
- Existing direct focused files: `tests/events-venues-regression.test.mjs`, `tests/event-booking-offline-idempotency.test.mjs`, `tests/event-quotation-regression.test.mjs`, `tests/enterprise-venue-packages.test.mjs`, `tests/verified-booking-contracts.test.mjs`, `tests/public-booking-group-hardening.test.mjs`. Integrate new focused tests into real package scripts rather than inventing script names.

Earlier in this chat, offline event retry tests passed 2/2, venue-package source checks 25/25 and event-quotation checks passed. The broader Events regression stopped at an outdated direct-`ipcRenderer.invoke` assertion after preload moved to its shared `invoke` transport. Fix/replace stale test expectations while retaining behavioral coverage; these earlier results are NOT acceptance for this future change or live SQL behavior.

## Deliverables and completion evidence

1. Cross-surface implementation and forward-only migrations/contracts, with focused regression coverage and affected builds.
2. Dated architecture/PROJECT_STATE update for the final financial/invoice model and outstanding deployment/repair risks.
3. Exact Hillsview preflight and audited repair manifest/results, with Doofy and Mr Montsheng outcomes stated separately. No credentials, contact details or payment proofs in committed documentation; retain only necessary record references and redacted business evidence.
4. Before/after operator walkthrough showing one named consolidated invoice, one ledger and correct Collection Queue behavior, including partial/settled/reconciliation states.
5. Migration application, live repair, installed version and acceptance status reported separately. Do not claim a source fix repaired existing records until the scoped repair and read-back actually passed.
6. Manual-impact assessment: Lodge-facing change; no Bar manual update expected if shared Bar behavior is unchanged. If implementation affects a customer-facing Bar surface, apply AGENTS.md's Bar documentation/package checks in that same change.

Do not finish with only the redirect or a renamed placeholder. The task is complete when identity, invoice grouping, deposits, collection visibility, historical Hillsview records and retry/reporting correctness are reconciled with evidence, or when a specific remaining externally dependent monetary decision is clearly recorded without blocking independently safe work.
