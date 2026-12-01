# DeepSeek review and Luna remaining work

Review date: 6 November 2026, Africa/Gaborone. Source and read-only live verification; no corrective application or database edits were made by the reviewer. Original requirements: `IMPLEMENTATION_HANDOFF_2026-11-06.md` in this directory.

Latest payment confirmation from the user, after calling the Hillsview client on 6 November: **the P900 was an error; the receptionist re-entered the original deposit against rooms.** This resolves the earlier economic ambiguity: the P500 Room 1 and P400 Room 4 postings are duplicates, not additional cash receipts. Actual payment is the original **P2,000 event deposit**. Luna must correct the two duplicate postings through an evidenced, server-authoritative, idempotent audited reversal/correction, preserving all receipt references and original deposit. This is not a cash refund and must not create a cash outflow, new deposit or customer credit. Reverify current receipt states to prevent repeating any correction. Existing approval controls remain applicable. Earlier passages requiring confirmation of the P900's meaning are superseded by this direct client confirmation; final agreed charges remain a separate check.

## Current continuation status — after source follow-up

- The producer-level customer identity issue described later in the original reviewer checkpoint is fixed. The event parent's `client_name` is projected as the customer; the event title remains separate display text. The new direct regression passes.
- Desktop event creation and payment intents are now durably queued before online RPC dispatch. Uncertain outcomes retain their exact RPC payload and idempotency key; changed payloads are blocked. The consolidated invoice collection path restores and retries the exact pending intent. A new focused test covers its uncertain result and same-payload retry.
- `getEventBookingDetails` now hydrates linked room IDs/dates and the accommodation booking's stored daily rate for `openEdit`. The group-collection modal is wired to `record_event_invoice_payment`; SQL will hold the event and linked room bookings and reject unreconciled mixed receipts before recording.
- Exclusive-lodge invoice totals now match the SQL projection without adding room accommodation twice. Offline event payment estimates no longer overwrite server-owned `amount_paid`, `balance_due`, or `payment_status`; they are stored in `_estimated_*` fields. Direct regressions cover both changes.
- Latest source checks: invoice/name/sort **9/9**, durable intents **6/6**; event, offline-event, quotation, venue-package, verified-booking and public group regression files pass **57/57**; `test:offline-queue-critical` passes. Main, renderer and Manager PWA typechecks pass; Manager PWA and Lodge desktop production builds pass. Preload typecheck still has six diagnostics in existing bridge typings (the new event methods have no reported errors).
- The migration is not deployed or behaviorally tested. Strict certificate verification is now configured with the authentic Supabase root CA (fingerprint matches `Supabase Root 2021 CA`); the guarded connection reached PostgreSQL startup but returned SQLSTATE `XX000` before SQL or disposable-marker validation. The configured `sslmode=no-verify` query option was removed in memory for this attempt. No database query or mutation was sent. Supabase documents the project-root-CA setup here: [Postgres SSL Enforcement](https://supabase.com/docs/guides/platform/ssl-enforcement), [Connect to your database](https://supabase.com/docs/guides/database/connecting-to-postgres). A reported shared-pooler intermediate certificate conformance issue also warrants preserving full verification: [Supabase issue #50862](https://github.com/supabase/supabase/issues/50862).
- A safe cash-neutral correction for the two duplicate receipts is still absent. Do not substitute a refund, delete/edit historical rows, or apply the incomplete migration. No live repair/payment mutation has occurred. Confirmed actual receipt remains P2,000; the agreed total charges and final balance remain unknown. Doofy remains assigned to eleven rooms; do not infer room 12 from the separate twelve-room physical inventory statement.
- No new LodgingOS release is cleared. The runbook's financial SQL, deployment, signed installer, in-place upgrade and operator acceptance gates remain unmet. No installer or release artifact was created or published.

## Implementation continuation — 6 November 2026

Source changes now address several findings above: R1's input UUID/customer target clobbering and payload-bound create replay are corrected in the draft migration; event projection read failures are marked incomplete; group lookup recognizes the standardized event key; desktop/PWA search and group ledger reads carry event identity; collection queue truncation is removed and unresolved receipts cannot be collected/refunded; natural room ordering/labels, explicit customer identity selection, whole-lodge daily-rate × nights preview, room-count snapshot, duplicate POS-charge handling, and exact Doofy parent name resolution are implemented. A focused pure regression suite passes 7/7, including the tied-created-timestamp invoice run 0259–0262. Main, renderer and Manager PWA typechecks and Lodge desktop/PWA production builds pass.

These results do **not** close deployment or historical repair. The migration has not been compiled/applied against disposable PostgreSQL, and the current draft does not yet supply a reviewed cash-neutral reversal contract for the two confirmed duplicate receipts. Therefore the P500/P400 correction, customer/group identity repair, and final balance remain unapplied/unverified. The confirmed payment meaning is no longer ambiguous; the agreed charge amount is. Doofy remains linked to eleven rooms despite the client-confirmed twelve-room physical inventory. Preserve original invoice numbers and all receipt references. The linked CLI status recheck was blocked because Supabase CLI tried to write telemetry outside the authorized workspace; the earlier read-only live status remains dated evidence, not a current deployment recheck.

Latest user clarification (supersedes the earlier nine-room uncertainty in R12): the user contacted the client and the client confirmed **12 physical rooms**. The user supplied a screenshot of the running Hillsview Rooms page showing 12 total, 10 available, 2 occupied, All view selected, and visible first-row cards for ROOM 10, ROOM 11 and ROOM 12. The current window is not established to be using the old nine-room cache; the screenshot proves these added room records reached it. Source orders room_number as text, resulting in 1,10,11,12,2,...,9; the UI maps all rows without a nine-row limit. Treat this as a room-ordering/label clarity issue, not evidence that Rooms 10-12 are invalid. Natural numeric ordering and duplicate-label cleanup are now implemented and covered by the app build. Doofy's event still has only 11 linked rooms, so verify the original reservation scope separately; do not add room 12 or invalidate room 10/11 charges solely because of the superseded nine-room report. The user confirmed the P900 total was duplicate re-entry of the original P2,000 deposit. The charge agreement remains unverified; the two duplicate receipts remain unreversed pending a cash-neutral audited correction contract.

## Verdict

### Original reviewer checkpoint after Luna's 7/7 source checkpoint (historical; see current continuation above)

Reviewer reran `node --test tests/lodge-event-invoice-model.test.mjs`: **7/7 pass**. The date-sort tie-breaker is implemented and preserves primary dates. Several initial findings are improved in source: lookup targets no longer clear new-event identity, creation has an operation-derived UUID/payload hash and key lock, unsupported parent columns were removed, failed parent reads mark the projection incomplete, event group keys align, POS double counting was removed from the helper, whole-lodge rate/count inputs were added, room order/labels improved, Collection Queue is no longer truncated, and desktop/PWA event ledger read plumbing was added. Treat earlier findings as the original review snapshot; recheck current code before making another fix.

However this is still a partial source checkpoint, not completion of the requested financial repair:

- A fresh **read-only direct PostgreSQL check** after Luna's final message successfully avoided the CLI telemetry restriction. Migration `20261106010000` remains absent; the new group/repair/payment-ledger functions are absent live. Doofy's event still has null customer ID and P2,000 event paid; all 11 children remain unnamed, with no invoice group links and child paid P900. The original three ledger entries remain unchanged. A CLI telemetry failure is not evidence that linked read-only verification is impossible.
- No tested cash-neutral duplicate-posting correction contract was added or executed. Confirmed actual money received remains P2,000. The user's explicit request to consolidate Doofy's invoices is unfinished.
- Consolidated event collection/refund/email/receipt/audit controls are largely disabled in the renderer. Safe gating avoids the old misrouting, but is not a complete usable invoice workflow; server-side mutation enforcement and supported audited contracts are still required.
- Creation/payment IDs are still held in React state/ref, without durable exact-envelope recovery across close/reload/restart. SQL creation hashing is an improvement, not a fix for uncertain intents being abandoned and replaced. Method is still absent from the payment-ref comparison.
- `getEventBookings` still does not load linked room dates/IDs or event_daily_rate for `openEdit`. The edit form still defaults checkout to booking_date and rooms empty. Existing accommodation events therefore cannot reliably save nonassignment edits.
- **Additional reproduced identity failure:** `summarizeEventInvoiceGroup({event:{id:'e',event_name:'Smith Wedding',client_name:'Doofy Mokoka',total_amount:100,amount_paid:0},roomRows:[{booking_id:'b',total_amount:400,amount_paid:0}]})` returns `customer_name = 'Smith Wedding'`, not Doofy Mokoka. The helper still prefers `event.event_name || event.client_name` and ignores contact as snapshot fallback. The current test named "event title never replaces the customer/contact identity" tests `resolveCustomerDisplayName` in isolation, not this real producer. Add the producer-level regression and fix the mapping.
- Migration/disposable SQL compilation, behavioral concurrency/tenant/retry/rollback testing, final authoritative monetary ownership model, scoped customer creation/group repair, duplicate reversal, deployment and installed-app acceptance are all still open. Final agreed charges must be checked independently of the now-confirmed duplicate-payment fact.

Luna should continue the full original task and these remaining items, rather than stopping at successful source builds or disabled event-group actions. Preserve the mixed checkout and revalidate mutable records before corrections.

Partial implementation; not ready to deploy. The redirect, customer selector, name-preservation helper, event-room invoice projection and a forward migration were added, but the financial workflow is not connected end to end. Hillsview's live records remain unrepaired. Continue from the current work; do not discard the mixed working tree.

The reviewed Lodge files are `src/main/domains/bookings.js`, `src/main/domains/events.js`, new `src/main/domains/bookingInvoiceModel.js`, `src/renderer/src/components/Bookings.jsx`, `Conference.jsx`, `BookingInvoices.jsx`, and new `supabase/migrations/20261106010000_lodge_event_group_invoices_and_names.sql` (1,474 lines at review time). The task-specific files are uncommitted. Other active Bar, TypeScript, PWA and public-site changes exist; preserve them. The separate TypeScript implementation chat was active during review and unrelated package scripts changed concurrently.

## Blocking findings

### R1 [P1] New SQL creation clears both the event ID and customer identity

Migration lines 357-360 select into `v_event_id`, `v_exclusive_booking_id`, `v_customer_id`, `v_client_name` during the idempotency lookup. On a new key, PL/pgSQL SELECT INTO with no rows sets all these targets to NULL. There is no restoration before the accommodation/parent inserts at lines 424/450. New creation therefore loses the supplied customer/contact and attempts a null event primary key (or fails earlier while creating the exclusive row). This repeats the exact 20260626123000 repair's bug, now also clearing customer identity. Separate existing-record lookup variables from immutable input/generated IDs; cover fresh creation and same-intent replay in disposable PostgreSQL.

Creation replay also returns an existing event without validating the original payload, and checks the key before the overlap lock without rechecking under the lock. A changed payload may be accepted as the old operation; concurrent same-key requests can conflict instead of recovering the committed result. Fix these together with durable intent handling, not by minting replacement keys.

### R2 [P1] Invoice reads request nonexistent event columns and hide that read failure

`bookings.js:3183` selects `conference_bookings.check_in` and `check_out`; neither exists on the verified live schema and the new migration does not add them. Only event-room read errors mark the invoice result incomplete at line 3185; event-parent failure silently uses the cache while the result may retain server-complete metadata. Meanwhile `BookingInvoices.loadInvoices` concurrently calls legacy `conference.getAll`, whose narrow select replaces that same cache without event identity/scope/payment fields. Grouping consequently depends on cache contents/races and may lose event receipts or identity. Read supported columns, derive accommodation dates from scoped linked bookings, preserve complete DTOs, and fail closed/mark incomplete on any required projection failure.

There is another contract mismatch at `bookings.js:3265`: the desktop group lookup expects `event:<uuid>`, but the migration creates `evt-<uuid>`. The desktop also does not select the new group's `event_booking_id`/name fields. It will fall back to a child invoice number instead of the new consolidated invoice identity. Use explicit server group/event IDs consistently.

### R3 [P1] New grouped invoice cannot collect or display its ledger correctly

`bookingInvoiceModel.js:86-87` emits `booking_id = event.id`, `booking_type = 'event'`, without an accommodation group ID. `BookingInvoices.jsx:1035` routes only `_accommodation_group` to group collection and `booking_type === 'conference'` to event collection; the new `'event'` row goes to `/bookings` with an event ID that is not an accommodation booking ID. Its Collect action cannot locate the booking. `LedgerModal` at line 225 still calls `bookings.getPayments(event.id)`, so it cannot show the event receipt plus child room receipts. Audit/refund/receipt/email/print paths have the same unresolved identity contract. Implement scoped authoritative group/event APIs and wire every action to the same invoice identity and ledger; do not pick an arbitrary child or simply relabel `'event'` as `'conference'` because event-only outstanding is not the whole group balance.

The exclusive-lodge path is still emitted through the old `eventGroups` projection. The UI suppresses its parent event when the exclusive booking is represented, even when the accommodation amount/paid differ from the event. Mr Montsheng's P2,500 event deposit can therefore remain invisible in that invoice.

### R4 [P1] New projection double-counts POS charges and assumes unreconciled receipts are independent

`bookingInvoiceModel.js:69-75` adds `event.charges_total` to `event.total_amount` again; existing `recalculate_event_totals` already includes event POS lines in `total_amount`. The conference fallback in `BookingInvoices.loadInvoices` repeats this addition. Reproduced by directly invoking the helper: event total 1,100 including POS charges 100 plus rooms 500 yields 1,700; correct nonduplicated charge is 1,600.

For the Doofy shape, the helper immediately returns paid 2,900 / balance 1,850 and no `reconciliation_required` state, despite the original handoff explicitly requiring evidence that the later P900 is independent of the P2,000 deposit. This unsafe balance can be displayed and offered for collection. Use a server-authoritative projection with explicit charge/payment ownership and allocation evidence. Surface unresolved reconciliation and gate unsafe collections/refunds; do not infer or overwrite a live balance. The SQL projection and desktop helper also use different whole-lodge total formulas, so merely fixing one caller is insufficient.

### R5 [P1] Retry protection is only in memory and does not preserve the exact operation

Conference creation uses React `operationId` state; the main event adapter still generates a fresh event ID on each call with the same operation ID. Payment uses a `useRef`, reset on close/reopen/reload, and compares event/amount but not method; changing amount after an uncertain response generates another key. No durable exact-envelope recovery or unresolved-intent fence was added. The new SQL creation has no payload-bound receipt store; update accepts an idempotency key only for an audit entry and does not use it for replay control. Persist original intent ID/envelope before dispatch, reject changed payload reuse, recover uncertain operations under the original ID across restart and enforce the same server contract during replay. Retain old pending queues/callers.

### R6 [P1] Historical repair can return failure after committing partial identity changes

Migration repair updates the event/customer and child bookings before calling `create_event_invoice_group`; at lines 1416-1418 it returns the group's failure object without raising an exception. A normal RPC transaction can then commit those earlier writes although it reports failure. The repair also lacks the planned reviewed membership/version preconditions and locks for every affected child/receipt scope. Repeated success updates timestamps/audit even when nothing changed; customer resolution chooses the earliest exact name match and can conflate people. Make the repair atomic on all failures, payload/version-bound, precisely scoped and idempotent with complete before/after conservation checks. Do not execute its current production write mode.

## Additional incomplete requirements

### R7 [P2] Whole-lodge pricing and room count were not carried over

Migration line 429 hardcodes `[ROOMS:1]`. Conference displays a current bookable-room count banner but has no daily-rate input or rate-times-nights calculation (`event_daily_rate` is absent from the component). SQL trusts `total_amount` rather than deriving the agreed whole-lodge daily rate × nights. Persist the authoritative room-count snapshot and pricing contract, without multiplying a whole-lodge amount by room count. Test accurate invoice/receipt labels after inventory changes.

### R8 [P2] Identity selection and fallback can still assign the wrong person/name

`Conference.jsx:327` silently chooses the first exact-name customer despite the adjacent comment claiming a display name is not used to merge identities. Require explicit existing-customer selection or an authoritative create intent; handle duplicate names. `bookingInvoiceModel.js:92` prefers event title over client/contact name if the customer cache lacks a linked name: a "Wedding title" example displays that as the customer instead of "Customer contact". New `invoiceNeedsIdentity` is defined but not used to provide an actionable recovery state. Verify distinct event title/contact identity across PDFs, search, receipts and PWA, not just replacing Walk-in Guest with another placeholder.

### R9 [P2] Existing event edits still cannot reliably save unchanged accommodation fields

`getEventBookings` does not return linked room IDs or accommodation dates. `openEdit` initializes room IDs empty and checkout to the booking date. Thus a venue-with-rooms edit can fail client validation or the new SQL assignment comparison even for a simple name/note change. The SQL only rejects nonempty `resources` changes and silently accepts attempts to clear existing resources; it accepts one matching child date rather than checking the complete assignment. Load the authoritative detail model for editing and either implement atomic assignment changes or visibly disable unsupported controls while allowing valid nonassignment edits.

### R10 [P2] Collection Queue still silently shows only four rows

`BookingInvoices.jsx:1184-1195` retains `.slice(0, 4)` with no full queue link/count or filter explanation. The original discoverability requirement is unimplemented. Search still does not include event title/group identity or retained child invoice references. Implement the complete queue or explicit preview + full view, correct group-level eligibility, and pending/reconciliation status.

### R11 [P2] PWA and supporting surfaces are not integrated

Migration expands `get_invoice_summary`, but `manager-pwa/src/lib/api.js::listInvoices` drops new group/event identity and reconciliation fields. PWA ledger still asks for booking payments using the representative booking ID, which cannot represent an entire group/event. Its failure fallback still builds individual booking invoices. Review PWA, public/quotation paths, reports, customer credit, POS folio additions, refunds and existing Legacy/offline callers against the final model. No related PWA changes, test coverage, Hillsview repair results or Lodge-specific PROJECT_STATE entry were present in the reviewed snapshot.

### R12 [P2] Room ordering confuses the inventory count; client now confirms twelve

During review the user initially asked: "how are there 11 rooms when the lodge only has 9 under rooms?" The user subsequently contacted the client and confirmed twelve physical rooms, with a screenshot showing records 10-12 already present in the running app. That latest confirmation takes precedence over the earlier nine-room uncertainty; the following cache investigation is retained as historical evidence, not as the current screen's proven cause.

A follow-up read-only query on the verified Hillsview lodge ID returned 12 distinct `rooms` rows labelled Room 1 through Room 12, all `accommodation_kind = room`, with ten status available and two occupied at query time. Doofy's event links to distinct Rooms 1-11; Room 12 is not linked. Specifically:

- ROOM 10: room ID `ee122a29-86fd-424f-b3ed-e1474ee1e93d`, rate 400, Doofy booking `b6bebc9b-eb76-4438-bb55-cbe71b0a5b3e`, invoice INV-2026-0261.
- ROOM 11: room ID `3311e9f9-130f-4906-978e-d81057c30482`, rate 400, Doofy booking `9c987602-08c0-45af-93fe-02c9de3e0f6b`, invoice INV-2026-0262.
- ROOM 12: room ID `a8e5fab8-2dcd-4b96-bdb4-4ac9f0896edd`, rate 400, no Doofy event link.

The live `rooms` schema has no is_active/deleted/archived_at columns; those fields are not a proven explanation. Source `rooms.js::_getAllRooms` reads all same-lodge rows (limit 200) and may fall back to a local cache on read failure. `Rooms.jsx` also has a status filter. Neither the actual installed app's active profile/project/lodge ID nor its filter/cache was inspected. Do not claim a particular cache/filter caused nine: the current available-status count is ten, not nine.

Follow-up local investigation established two different saved Hillsview inventories:

- `%APPDATA%/tsa-bonno-hospitalityos/profiles.json` selects the SAME Hillsview lodge ID. Its `boroko-cache/profiles/938f5dfc-0a15-4cda-b24b-3ae04c54d0f3/rooms.json` contains exactly nine rows, Rooms 1-9, last modified **28 August 2026 at 13:35 Africa/Gaborone**. Cached settings confirm The Hills View Lodge PTY LTD.
- `%APPDATA%/Tsa Bonno LodgingOS Dev Desk/profiles.json` also selects the SAME Hillsview lodge ID. Its corresponding room cache contains 12 rows, Rooms 1-12, last modified **6 November 2026 at 12:44 Africa/Gaborone**. Cached settings confirm the same lodge. Electron processes from this repository are running; they were not restarted/modified.
- Live PostgreSQL `created_at` shows Rooms 1-9 were created 18 June; ROOM 10 was added **18 October 2026 at 14:12:54 Africa/Gaborone**, ROOM 11 at **14:13:45**, ROOM 12 at **14:14:17**. These are later inventory additions, not duplicate IDs returned by the event join. Who added them and whether the physical lodge actually expanded remains unverified.
- This explains why a nine-room saved inventory and the current twelve-room records coexist for the same Hillsview lodge. It is not a wrong-lodge match. The older cache predates the additional room records; no archive flag explains their absence there. The actual visible window/filter was not inspected, so do not state as proven that the user's current screen is reading the old cache. Confirm its runtime/profile/cache source and the legitimacy of the Oct 18 additions, without deleting caches or signing the user out.

Before asserting the invoice total or changing availability, reconcile the app's actual identity and list with this live project, inspect creation/audit history for extra room rows and event memberships, and establish which rooms legitimately exist and were reserved. The 4,750 total is the sum of 11 database charges, NOT proof of an agreed charge for nine physical rooms. Do not simply delete Rooms 10-12 or their historical bookings, and do not add room 12. Preserve audit/receipts; correct unsupported inventory/charges only through an evidenced authoritative repair. This new requirement supersedes any assumption in the original handoff that the 11 room charges are necessarily valid.

## Live status reverified

Read-only linked PostgreSQL inspection during this review, approximately 12:40 Africa/Gaborone on 6 November:

- No `supabase_migrations.schema_migrations` entries at/after `20261106000000`; the new migration is not deployed.
- `create_event_invoice_group` and `repair_event_invoice_identity` do not exist live. The live `create_event_booking` hash remains `5b50ec6b4eaf4eb443b78a1a81815bd3`, unchanged from the original investigation.
- Neither event check-in/out columns nor the new group event/name columns exist live.
- Hillsview lodge `938f5dfc-0a15-4cda-b24b-3ae04c54d0f3` still has 12 bookings with null customer IDs.
- Doofy event `3f591487-99d1-40f5-9e91-74886c68107d`: customer null, scope venue_with_rooms, total 0, paid 2,000, balance 0. Its 11 child bookings are all unnamed, total 4,750, room paid 900, invoice-group links 0. Three associated receipts total 2,900; their accounting meaning still requires reconciliation, not an assumed final balance.
- Mr Montsheng event `bce01d80-822b-4ba1-ab8c-88d4b87b32f6`: customer null, total 0, paid 2,500; exclusive booking `fcddfc11-e64b-4ebc-bd0e-4ad0970fa9c5` unchanged.
- These were SELECTs inside read-only transactions. No repair, migration deployment or real customer trade was performed.

## Checks actually run by the reviewer

Passed:

- `npm.cmd run typecheck:main`
- `npm.cmd run typecheck:renderer`
- `npm.cmd run test:financial-integrity`
- `npm.cmd run test:mesh-multi-room`: 6/6 (existing Electron stub broadcast warnings; assertions pass)
- `npm.cmd run build`: Lodge production build succeeds; existing Vite chunk warnings. No installer built/restarted.
- Existing offline exclusive-booking retries 2/2 and event quotation regression, invoked with `node --test tests/event-booking-offline-idempotency.test.mjs tests/event-quotation-regression.test.mjs tests/events-venues-regression.test.mjs`.

Failed:

- That combined focused command exits 1: `events-venues-regression.test.mjs:261` still expects direct `ipcRenderer.invoke`, a pre-existing stale assertion. This does not validate the new migration.
- Direct helper probes reproduce R4. These were diagnostic invocations, not added regression tests.
- Scoped `git diff --check` flags trailing whitespace/CRLF handling across the candidate booking changes. Preserve repository line-ending policy when correcting files; avoid formatting unrelated work.

Not verified: new migration compilation/application and behavior in disposable PostgreSQL; new end-to-end creation/collection/refund/ledger/PDF workflows; installed app acceptance; PWA group compatibility; historical repair. No new Lodge-specific regression tests or validation evidence were present.

## Luna execution order

1. Read this report, the original handoff and AGENTS.md; recheck the shared working tree. Preserve unrelated Bar/TypeScript work and avoid broad format/checkpoint commits.
2. Establish one explicit server-authoritative invoice/receipt/allocation model, then fix R1-R6 with behavioral tests. Do not deploy the current migration as-is. Check whether it remains unapplied before choosing to amend the draft or add a forward repair.
3. Complete R7-R12 and original cross-surface requirements. The client now confirms 12 rooms and the screenshot shows all 12 loaded; fix natural room ordering/labels and do not treat the old nine-room cache as the active screen. Separately verify Doofy's original 11-of-12 reservation scope, agreed charges and receipt ownership. Validate exact whole-lodge count/rate, selected-room versus exclusive scope, customer identity, complete queue and all invoice actions.
4. Run focused tests, meaningful disposable SQL atomicity/concurrency/retry/tenant tests and affected product builds. Correct stale test expectations without weakening behavior checks.
5. Prepare deterministic dry-run Hillsview repair and payment reconciliation evidence. Only apply reviewed, supported corrections under the user's existing authorized scope and normal deployment controls. Never fabricate an agreed charge, replay the P2,000 as another receipt, duplicate allocations, delete issued invoice history or expand Doofy from 11 to 12 rooms without evidence. If the exact economic meaning of the P900 cannot be established, keep that monetary decision explicitly unresolved while finishing independent safe work.
6. Record final architecture/PROJECT_STATE, manual-impact decision, deployment parity, scoped repair read-back and installed acceptance separately. Report what remains and why. Do not call the work complete merely because compilation passes or the redirect opens a modal.
