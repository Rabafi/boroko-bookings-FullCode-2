# Revenue Integrity and Internal Controls — Build Plan

Status: **Implementation brief. No production rollout is authorised by this document.**
Created: 2026-12-03
Revised: 2026-12-03 (product-wide controls and live rollout decisions, see §8.1 and §15)
Owner: unassigned
Intended use: product-wide implementation, compatibility verification and release review.

An explicit implementation handoff from the user activates this brief. A [VERIFY] item requires evidence for the affected workflow. A [DECISION] item gates only the behaviour that needs that decision. Keep that behaviour disabled or pending and continue all independent implementation and testing.

---

## 0. Urgent pre-work — live authorization holes

**The linked Supabase catalog confirms the authorization gaps below.** Contain them in a security release before Phase 1. The release also covers unapproved refund paths and test reset as specified in §7.11.

Three rules govern this section:

1. The hole is closed **inside the function**, not by trusting the caller.
2. **Do not revoke `anon`.** The desktop authenticates with the `anon` database role plus an `x-boroko-session` header (`src/main/domains/authClients.js:24-36, 73`); `app_current_user_id()` reads that header (`…baseline…:1892-1908`). Revoking `anon` would break every legitimate desktop write. This corrects the round-2 recommendation.
3. The correct grant change is `revoke … from public` (drop the implicit PUBLIC grant), keep the explicit `anon, authenticated` grant the transport needs, and add session + lodge + capability checks inside.

### 0.1 Booking-charge void is unauthenticated

`delete_booking_charge(uuid, uuid, text)` is `SECURITY DEFINER`, a bare `UPDATE`, and has no role check, no session check, no tenancy assertion, no capability check and no audit row (`supabase/migrations/20260711161000_database_lint_gate_repair_pass2.sql:226-251`). Round 3 confirmed on the linked project that it is executable by `PUBLIC` and `anon`.

That is not a cosmetic signature problem:

- Voiding sets `voided_at`; `trg_sync_charges_total` then reduces `bookings.charges_total` and recomputes `payment_status` (`…baseline…:10962-10993, 18715`).
- The charge audit trigger fires on `INSERT` or `DELETE` only (`…baseline…:18722`), so a void (`UPDATE`) leaves **no audit row**.
- Therefore any caller who knows a charge id and lodge id can reduce what a guest owes, with no identity and no trace.

Two contract problems sit on top:

- The live function is 3-arg with `p_id`. The desktop calls 4 named args with `p_charge_id` and `p_expected_booking_updated_at` (`src/main/domains/bookings.js:2526-2531`). If the live catalog really is 3-arg, the desktop online void **fails outright**; verify before assuming the feature works.
- POS voids call the 3-arg form internally (`20261005060000_luna_pos_void_intent_exact_replay.sql:123`), so the security hole and the desktop regression are independent.

Minimum fix for Phase -1:

1. `revoke execute … from public`; keep `grant … to anon, authenticated` so the desktop keeps working.
2. Require an active, lodge-scoped staff session and the existing desktop manager/admin/super_admin role policy. Resolve the owner mapping explicitly and route authorised POS reversals through the protected internal mutation. The rollout and compatibility contract is in §8.1.
3. Capture actor, reason, prior `voided_at`, and write an audit row.
4. Ship guarded, unambiguous compatibility wrappers for verified installed caller signatures before removing any signature. Preserve the desktop expected version and existing queued payloads. See §8.1.

### 0.2 Housekeeping write is unauthenticated

`update_room_housekeeping` is `SECURITY DEFINER`, performs a bare `UPDATE`, and has no capability check, no tenancy assertion, no actor capture and no audit row (`…baseline…:12703-12723`). `p_lodge_id` is caller-supplied.

- The desktop gates it **only in the main process** (`src/main/index.js:7403`). The RPC is the real perimeter.
- The Manager PWA calls the RPC directly with no gate: `manager-pwa/src/lib/api.js:907-911`, absent from the blocked-mutation set at `:92-103`, flushed at `:2025`. It does not call `app_reject_pwa_financial_mutation()`.
- The live grant is `PUBLIC`, `anon`, `authenticated`, `service_role`, `postgres` (round 2; originating grant at `supabase/migrations_archive/2026-05-26-pre-baseline/20260326_room_rpcs.sql:102`). **An unauthenticated caller can flip `housekeeping_status` for any room in any lodge.**

Minimum fix:

1. `revoke execute … from public`; **keep** `anon` and `authenticated`.
2. Inside: `app_require_lodge_role(p_lodge_id, array['operations','manager','admin','super_admin'])`, or a lodge `app_require_capability(p_lodge_id,'housekeeping.manage')`. Do **not** use `_restaurant_require_capability` (see §7.3).
3. Capture actor + previous status; write an audit row.
4. Enforce the PWA session-type policy in the function. Verify installed workflow and queue usage before restricting a supported action. See §8.1.

### 0.3 Turnaround writes bypass the same role split

`start_turnaround` allows `receptionist` and sets `rooms.housekeeping_status = 'dirty'` (`supabase/migrations/20260705107000_housekeeping_command_center.sql:112-125`). `complete_turnaround` sets it to `clean` but restricts to manager/admin/super_admin/operations (`:127-139`). Neither writes an audit row.

A role split that removes `housekeeping.manage` from reception but leaves `start_turnaround` open is not a split. Include both functions in C-03 and its tests.

Phase -1 covers §§0.1–0.3 and the refund and reset containment in §7.11. The complete authorisation matrix and compatible rollout are in §8.1. The broader capability split stays in Phase 1.

---

## 1. Why this exists

A lodge customer reported that the receptionist stopped recording bookings and pocketed the cash. The owner noticed only because he physically saw rooms occupied with no matching revenue in the system.

The current product cannot detect this. This plan defines the controls that would let the owner detect it, attribute it, and reduce how easy it is to do — while being explicit about what software cannot do.

**The honest framing for the customer:** software cannot see a room. It cannot stop a person taking cash and not entering a booking. What it can do is make an unrecorded stay *collide* with an independent record, and make every recorded action attributable and reversible. Prevention is process; detection and accountability are software.

This framing must not be softened in customer-facing material. Overclaiming here is how a product loses trust the second time.

---

## 2. Scope

In scope:

- All client lodges on the affected booking, payment, occupancy, housekeeping and night-audit paths. Phase -1 protections apply across those lodges. Configure later operational controls per lodge where staffing, enabled features or payment methods differ.
- Role and capability design for those paths.
- Reconciliation/exception detection for the lodge financial surface.
- Owner-facing oversight, manual key custody, guest receipt reporting, and reconciliation against lodge-controlled payment and bank records.
- Server-side enforcement of all of the above.

Out of scope (named so reviewers do not expand it):

- Legacy POS mesh and Bar local authority internals (they already have cash-up, journal signing and approval contracts). Reuse their patterns; do not re-implement them.
- CCTV, door-lock hardware, or biometric integration (procurement, not engineering).
- Public booking site fraud.
- Payroll, supplier fraud, inventory shrinkage.

---

## 3. Verified current state

Evidence gathered by reading source on 2026-12-03. Line references are to the working tree at that point.

| # | Finding | Evidence | Implication |
|---|---|---|---|
| 1 | Financial reconciliation checks only ledger-vs-ledger consistency: `payment_mismatches`, `charge_mismatches`, `invoice_gaps`, `duplicate_invoices`, `orphan_invoices`, `folio_pos_mismatches`, `pos_return_mismatches`, `credit_mismatches`, `pos_void_mismatches`. | `src/main/domains/finance.js:274-284`; contract `financial-reconciliation-v1` at `finance.js:307-350` | The engine is mature and strict. It is the right host for new controls. It has no notion of physical reality or arrival time. |
| 2 | `run_night_audit_checks` derives arrivals, departures, no-shows and in-house occupancy **entirely from `bookings`**. It never captures an actual room count. | `supabase/migrations/20260711191000_hotel_rate_night_audit_overload_repair.sql:126-296` | An off-book stay produces **zero** exceptions. The night audit cannot generate the observation the owner made by walking the property. |
| 3 | `rooms.status` is normally derived from booking status: `checked_in → occupied`, `checked_out/cancelled → available`. | `src/main/domains/bookings.js:1785-1787` | System occupancy is definitionally booking occupancy. The only exception is the manual edit path in finding 13. |
| 4 | `rooms.housekeeping_status` exists as a separate field with its own RPC. | `src/main/domains/rooms.js:237`; IPC `rooms:updateHousekeeping` at `src/main/index.js:7402-7403` | A potential independent tripwire — but see 5 and 6. |
| 5 | `update_room_housekeeping` is `SECURITY DEFINER` and a bare `UPDATE`: no capability check inside the function, no actor capture, no audit row. The desktop gates it only in the main process; the PWA calls the RPC directly with no gate. | `supabase/migrations/20260526101632_baseline_20260526_remote_schema.sql:12703-12723`; `src/main/index.js:7403`; `manager-pwa/src/lib/api.js:907-911, 92-103, 2025` | Server-side truth of "who set this room clean" does not exist, and the write is reachable from a surface with no gate at all. See §0. |
| 6 | `receptionist` holds `housekeeping.manage` by default. | `src/shared/accessControl.js:357-380` | The suspect can set the tripwire that is supposed to catch her. |
| 7 | `receptionist` also holds `bookings.manage`, `payments.record`, `prepayments.receive`, `prepayments.allocate`. | `src/shared/accessControl.js:357-380` | One role performs create → collect → post → reconcile the room. The entire fraud cycle in one login. |
| 8 | Housekeeping changes are logged only to a local `activity-log.json`, capped at 500 entries, on the workstation. | `src/main/domains/operationalLog.js:238-258` | Not evidence. Editable on the suspect's own machine. |
| 9 | Refund approval workflow exists (`pending_approval`, `refund_approval_log`). POS void approval with a manager PIN exists and is verified server-side. | `src/main/domains/bookings.js:479, 585-598, 2067-2090`; `supabase/migrations/20261005060000…:104-109` | Approval primitives exist. Reuse them; do not invent a second mechanism. **But the approval is not binding:** see 14–17 and 22. |
| 10 | Guest messaging declares `sms` and `whatsapp` channels, but **no provider adapter exists** — both report `not_configured` and must never report "sent". Only email works, via local SMTP on the workstation. | `src/main/domains/guestMessaging.js:11-70` | The "guest as witness" control is **not available today**. It requires a provider integration and server-side sending. Downgraded from "available" to "build". |
| 11 | No door-lock, key-encoder or card-log integration exists anywhere in `src/`. | repo grep, 2026-12-03 | The strongest reality check is unavailable without hardware procurement. |
| 12 | POS cash-up exists (blind count, variance, proof attachments). No equivalent front-desk shift cash-up was found. | `build/bar-local-server/server/db/migrations/0086_atomic_cashup_handover.sql`; `0087_blind_cashup_query_projection.sql`; cash-up UI under `src/renderer/src/components/hospitality-pos/` | Reception cash has no drawer reconciliation. |
| 13 | `Rooms.jsx` exposes `occupied` among editable statuses, and `update_room` (server, `app_require_lodge_role` manager/admin/super_admin) **permits setting `occupied` with no booking and overwriting a checked-in room's status**. It has no audit row. | `src/renderer/src/components/Rooms.jsx:26`; `supabase/migrations/20260703180500…:344-440` | **Confirmed desync path.** `update_booking_status` will later overwrite it, but in between the room board can disagree with the ledger. Needs an audit + reconciliation guard (question 9). |
| 14 | `record_booking_refund` is a refund primitive that **does not require the approval workflow**; it only needs a finance/manager/admin/super_admin session and an idempotency key. | `supabase/migrations/20260526101632…:9696-9719` | A manager can refund with no second approver, bypassing `approve_booking_refund` entirely. |
| 15 | `update_booking_payment` applies a **signed delta**: a negative `p_amount` reduces `amount_paid` regardless of `p_type`, works on checked-in bookings, includes `receptionist` in its role list, and has no approver parameter or `payments.refund` server check. Only `v_new_paid < 0` is blocked. | `supabase/migrations/20260612193000…:1674-1795` (latest 8-arg body) | **The most direct cash-out path.** Reduction of a paid balance is reachable from the desk via direct PostgREST, without approval, during a stay. |
| 16 | `reset_test_data` is `SECURITY DEFINER` and deletes from `financial_audit_log` **without an inner `app_require_lodge_role`** (it requires test mode + the phrase only). | `supabase/migrations/20260526101632…:10008-10026`, `:10118-10119`; grant to `authenticated` at `supabase/migrations_archive/2026-05-26-pre-baseline/20260425_test_data_reset_tool.sql:317-318` | The audit log is not append-only server-side; the client-side RLS story is true but incomplete. Any authenticated user can call it when test mode is on. |
| 17 | `delete_booking_charge` is `SECURITY DEFINER`, a bare `UPDATE`, with no role, session, tenancy, capability or audit check; it is granted to PUBLIC by default. Voiding reduces `bookings.charges_total` through a trigger, and the charge audit trigger ignores UPDATE. | `supabase/migrations/20260711161000…:226-251`; `…baseline…:10962-10993, 18715, 18722` | **Live unauthenticated financial write.** Any caller with a charge id can reduce what a guest owes, with no trace. See §0.1. |
| 18 | The desktop calls RPCs as the **`anon` database role** with an `x-boroko-session` header, not as `authenticated`. `app_current_user_id()` resolves the actor from that header. | `src/main/domains/authClients.js:24-36, 73`; `…baseline…:1758-1763, 1892-1908` | Revoking `anon` breaks desktop writes. The correct fix is an in-function session + lodge + capability check, not a grant revocation. |
| 19 | `start_turnaround` lets `receptionist` set `rooms.housekeeping_status = 'dirty'`; `complete_turnaround` sets `clean` but excludes reception. Neither audits. | `supabase/migrations/20260705107000…:112-139` | A housekeeping role split must cover the turnaround workflow, not only `update_room_housekeeping`. |
| 20 | Reconciliation v1 is hard-coded in two places: the server validation report refuses any other `calculation_version`, and the desktop rejects anything but `financial-reconciliation-v1`. Stored reports and validation receipts are immutable. | `supabase/migrations/20261005040000…:72-79`; `src/main/domains/finance.js:310, 681`; immutable triggers at `20261005040000…:50-53` | A v2 upgrade is a coordinated contract migration, not a drop-in category extension. Old receipts must remain verifiable. |
| 21 | The Financial Exceptions report already emits `refund_without_approval` (critical) and `cancelled_unresolved` (warning). | `supabase/migrations/20260621160000_fix_financial_exception_orderby.sql:104-126, 129+` | Reuse and extend these predicates rather than inventing a parallel detector — but note `refund_without_approval` only checks that *any* approval row exists for the booking, so one approval can cover several refunds. |
| 22 | The latest POS void RPC validates the approver's PIN **server-side** and derives the requester from the session. It still does not forbid the approver being the requester. | `supabase/migrations/20261005060000…:52-56, 104-109, 127-128`; `_pos_validate_pin_internal` at `20260618210000…:136-190` | **Corrects round 2.** POS voids are the strongest existing pattern; reuse them. The residual gap is separation of duties, not identity. |

Additional items to verify before implementation:

- **[VERIFY]** Whether any tenant actually relies on `receptionist` holding `housekeeping.manage`. This changes whether C-03 is a silent access removal or needs a migration notice.
- **[VERIFY]** Confirm runtime receipt usage. Source search found no caller for `get_next_receipt_number`. The customer-credit receipt sequence has a separate trigger. Check ordinary lodge receipts before enabling C-11.
- **[VERIFY]** Runtime evidence for no-show and cancellation volumes, room attribution for day-use entries, offline-queue continuity and test-reset usage. Day-use records use `pool_day_use` in source.

Resolved across rounds 1–3 (no longer open):

- **Approver ≠ actor is NOT enforced on booking refunds.** `approve_booking_refund` (`20260625120000…:37-51`) checks the caller's role, requires `p_approved_by`, and requires that user to be manager/admin/super_admin — but never compares approver to requester, and never compares `p_approved_by` to the session. Both `p_approved_by` and `p_requested_by` are caller-supplied. `verify_refund_approver_pin` returns a PIN-matching manager without excluding the current user, is called by the client, and is not re-checked inside the RPC. See T8, T15, C-06, C-17.
- **POS voids are stronger than booking refunds, and round 2 overstated the gap.** The latest `approve_pos_void_with_pin` derives the requester from `app_current_user_id()` and verifies the approver's PIN server-side with `_pos_validate_pin_internal` (`20261005060000…:52-56, 104-109`). The approver identity is therefore PIN-bound, not caller-asserted. The residual defect is only that `approver = requester` is allowed. Reuse this pattern; add separation of duties. See finding 22.
- **A second refund path bypasses approval.** `record_booking_refund` (`…baseline…:9696`) needs only a finance/manager/admin/super_admin session and an idempotency key; it refuses checked-in/checked-out bookings, so it is narrower than the payment path. `update_booking_payment` (`20260612193000…:1674-1795`) accepts a negative amount of any `p_type`, includes `receptionist`, and works on checked-in bookings. See T16, T17, C-18.
- **The charge-void path is a live unauthenticated financial write.** See §0.1, finding 17, T21.
- **The PWA path is ungated.** See §0.2 and finding 5.
- **The housekeeping execute grant is live.** `PUBLIC`/`anon` confirmed on the linked project in round 2. See §0.2.
- **The desktop uses `anon` + a session header.** See finding 18. Any fix that revokes `anon` breaks the desktop.
- **`financial_audit_log` is append-only to clients only.** RLS allows select-own-lodge only, but `reset_test_data` deletes from it without a role check, and there is no hash chain. Grant is to `authenticated`, not `anon`. See finding 16, C-19.
- **Receptionists cannot delete bookings or payments.** No `bookings:delete` IPC and no `delete_booking` RPC; `delete_booking_charge` is a void (`voided_at`), not a delete — but it is unaudited and unauthorised (§0.1). The remaining deletion risk is `reset_test_data` and the test-mode path, not the desk.
- **`created_at` cannot be forged on lodge paths.** `create_booking`/`update_booking_payment`/`update_booking_status` set server `now()`; `update_booking` cannot set `created_at`. Replay therefore records *replay* time, which is exactly why `client_operation_at` must be added (C-08). No `prev_hash`/sequence chain exists in the desktop queue (Legacy POS has signed journals).
- **Role naming does not match the proposal.** App roles are `cashier, supervisor, receptionist, operations, finance, manager, admin, super_admin`; `owner → admin` and `night_audit → receptionist` in `normalizeAppRole` (`src/shared/accessControl.js:675-690`); there is no app `housekeeping` role (`operations` owns `housekeeping.manage`). Existing caps are `night_audit.close/reopen/checks` (feature `night_audit_enterprise`); there is no `night_audit.force_close`, `settings.controls`, or `bookings.create/edit/cancel/no_show` yet. C-10 and C-17 must reconcile against real names.
- **`close_night_audit` already blocks on critical exceptions and already auto-marks no-shows.** It blocks unless `p_force`, but `night_audit` may force, force is not itself recorded as an exception, and the only `critical` currently emitted is `already_closed`, which short-circuits — so the block is effectively dead code. See §7.10 and C-13.
- **`run_night_audit_checks` has a field bug:** it returns `'open_folios', v_in_house` instead of the open-folio count. Do not build on that field.
- **Day-use lives in `pool_day_use`.** Confirmed in `src/main/domains/pool.js:60-71`. Question 10 is answered; the remaining question is whether it can hide an overnight stay (it cannot by itself, but an hourly stay with no folio still produces no revenue).
- **`get_next_receipt_number` has no caller** in the current migrations, and no lodge surface consumes it. C-11 stays conditional.
- **Customer-credit receipts are numbered by a trigger.** `assign_customer_credit_receipt_number` consumes `customer_credit_receipt_sequences` on `customer_credit_ledger` inserts (`20260621170000…:15-39`). C-11 may cover that sequence; ordinary lodge payments still have no receipt sequence.
- **Reconciliation v1 is hard-coded on both sides.** See finding 20; v2 needs a versioned rollout, not a replacement.

---

## 4. Design principle: three axes

Fraud is detectable only where two independent records must agree. The product currently checks one axis.

| Axis | Question | Current coverage |
|---|---|---|
| **Ledger ↔ ledger** | Do the books agree with themselves? | Yes — nine reconciliation categories. |
| **Ledger ↔ reality** | Does the money match who actually slept here? | **None.** |
| **Ledger ↔ time** | Did this entry arrive when it claims to? | **None.** |

Every control below belongs to one of these three axes. Reviewers should reject proposals that add more ledger-vs-ledger checks and call it fraud prevention.

---

## 5. Threat model catalogue

Each pattern below is a hypothesis to design against. The "detectable?" column is the honest answer for the *current* build.

| ID | Pattern | How it hides | Detectable today |
|---|---|---|---|
| T1 | Off-book cash rental | Stay never entered | No |
| T2 | Entered then cancelled after stay | `cancelled` with room used | No (no reality check) |
| T3 | Entered then marked no-show | `no_show` with deposit kept | Partially — `close_night_audit` **auto-marks** overdue `confirmed`/`pending` as `no_show`, so the system generates these itself |
| T4 | Comp / 100% discount | Revenue zeroed with reason | No policy floor check |
| T5 | Rate override below plan | Cheap rate, cash difference pocketed | No floor check |
| T6 | Payment taken, never posted | Cash in hand, folio open/zero | Partially (`unpaid_balances` warns, does not attribute) |
| T7 | Deposit taken, booking cancelled, refund not processed | Customer never chases | No |
| T8 | Fictitious refund / void after payment | Money out, no goods | Approval exists; self-approval **confirmed possible** |
| T9 | Backdated entry after an audit | Recorded "offline", replayed later | No |
| T10 | Housekeeping collusion | Room status falsified by the desk | No (same role, no audit) |
| T11 | Shared login / borrowed PIN | Attribution defeated | No (no front-desk session binding) |
| T12 | Day-use / hourly stay not recorded | Short stay, no folio | No |
| T13 | Room move to hide occupancy | Move record obscures original room | Partially (`pending_room_moves` info only) |
| T14 | Receipt not issued | No paper trail for the guest | No (no receipt sequence check on desk) |
| T15 | Approval under someone else's name | `p_approved_by` is a caller-supplied parameter, not derived from the session | No (any manager with role access can assert another manager's identity) |
| T16 | Refund without any approval | `record_booking_refund` needs no approver | No |
| T17 | Reduce a paid balance from the desk | `update_booking_payment` applies a signed delta, so **any** negative `p_amount` reduces `amount_paid` regardless of `p_type`, including on checked-in bookings; role list includes `receptionist` | No |
| T18 | Force the night close past exceptions | `night_audit` may pass `p_force`; force is not recorded as an exception | No |
| T19 | Wipe audit history via test reset | `reset_test_data` deletes `financial_audit_log` with no inner role check | No (test mode + phrase only) |
| T20 | Room marked occupied/vacant by hand | `update_room` permits `occupied` with no booking; no audit | No |
| T21 | Void a booking charge to erase what a guest owes | `delete_booking_charge` has no auth, no audit, and reduces `charges_total` | **No — live unauthenticated write** |
| T22 | Set housekeeping through the turnaround workflow | `start_turnaround` allows `receptionist`; no audit | No (role split applied only to the other RPC) |
| T23 | Claim offline authority that never existed | `client_operation_at` is client-supplied; a compromised client can backdate a queued money action | No (flag-only; no capture-time proof) |
| T24 | Payment diverted or withheld before deposit | Guest receipts, provider settlements and bank deposits lack a common reconciliation | No front-desk end-to-end match verified |

---

## 6. Control register

Class: **P** = preventive, **D** = detective, **C** = corrective/recovery.
This table is the primary deliverable. A control not on this register does not exist.

| ID | Threat | Control | Class | Enforcement point | Phase |
|---|---|---|---|---|---|
| C-01 | T1, T10, T12 | Physical room count recorded in night audit, compared to booking-derived occupancy. **Only an independent observation (`walk` or `lock_log_import`) can complete a batch**; `front_desk_report` is advisory and raises an exception. Compare at a defined local cutoff, with `checked_in` as in-house expected and `confirmed` arrivals tracked separately | D | New RPC + append-only table; capability `night_audit.room_count` | 2 |
| C-02 | T1, T2, T3 | `physical_occupancy_variance` and `unbooked_housekeeping_cycle` reconciliation categories, derived from the independent count | D | `financial-reconciliation-v2` contract | 2 |
| C-03 | T10, T20, T22 | Guard and audit direct housekeeping and turnaround writes using active session, lodge, role/capability and session-type policy. Preserve authorised installed workflows during containment. Move reception to the Phase 1 reporting workflow once available | P/D | Room and turnaround RPCs plus role policy | -1 (containment), 1 (role split) |
| C-04 | T2, T3 | `cancelled_after_stay` / `no_show_with_activity` categories | D | Reconciliation categories | 4 |
| C-05 | T4, T5 | Rate/discount floor with mandatory approved override; `rate_below_floor` category | P/D | Booking/payment RPC + reconciliation | 4 |
| C-06 | T8 | Approver ≠ actor enforced server-side on **every** approval path, including POS void (which already verifies the PIN server-side); **approval identity derived from the session or a verified PIN, never a caller-supplied uuid**; `self_approved_override` category | P/D | Approval RPCs + reconciliation | 3 |
| C-07 | T7 | Refund/deposit reconciliation: deposit received vs refund settled or retained | D | Reconciliation category | 4 |
| C-08 | T9, T23 | `backdated_posting` via client-vs-server timestamp drift; offline replay flagged after business-date close; queue continuity evidence | D | Reconciliation category + queue metadata | 4 |
| C-09 | T6 | Front-desk shift cash-up (expected vs declared, blind count, variance) | D | New cash-up contract mirroring POS | 7 |
| C-10 | T11, T23 | Attendance-bound front-desk session; every money action carries session identity. **Offline capture is attestation, not proof:** high-risk intents are held or online-only when capture-time authority cannot be attested | P | Session binding + capability check + hold queue | 3 |
| C-11 | T14 | Gap detection over **existing** receipt sequences — no new numbering scheme. `customer_credit_receipt_sequences` is active via trigger; `pos_receipt_sequences` exists but `get_next_receipt_number` has no caller. Drop this control for ordinary lodge payments if they issue only invoices, since `invoice_gaps` already covers that. | D | Existing sequence tables + reconciliation | 5 (only if applicable) |
| C-12 | T1, T2, T5 | Server-originated guest confirmation (SMS/WhatsApp) on booking and payment receipt | P/D | Server-side messaging, not workstation | 5 |
| C-13 | T18 | Night close blocked by unresolved critical findings; force restricted to owner/admin, recorded as its own exception, and never allowed for `night_audit`. Must first emit a real `critical` from the room count, because today the only critical is `already_closed`, which short-circuits. **Close is atomically bound to the count batch revision, the roster snapshot and the exceptions it reviewed**; a later count revision reopens or annotates the close | P | `close_night_audit` + `run_night_audit_checks` | 2 |
| C-14 | all | Owner-facing Control Health page **and daily exception digest**, showing whether each control is enabled and current | D | New read surface | 6 |
| C-15 | T1, T5, T10, T12 | Independent spot checks sampled from room inventory, including vacant rooms, plus a separate sample of recorded bookings | P/D | Server-selected tasks | 2 (rooms), 6 (bookings) |
| C-16 | all | Control tests in CI: every category has a positive and a negative test | — | `tests/controls/` + meta-test | every phase |
| C-17 | T15 | Every actor field derived from the session — `p_approved_by`, `p_requested_by`, `p_closed_by`, `p_reopened_by`, `p_resolved_by`, `p_recorded_by` may not select an arbitrary user | P | All approval/close/refund RPCs | 3 |
| C-18 | T8, T16, T17 | Close unapproved refunds and negative payment paths. Bind independent approval to the exact action. Set an explicit policy for all balance reductions, including credit reversals and cash-neutral corrections | P | Refund/payment/credit RPCs | -1 (containment), 3a (full coverage) |
| C-19 | T19 | Require an authorised owner/admin session and a server-verified test lodge. Preserve original financial audit evidence and append a separate reset event | P | reset_test_data | -1 |
| C-20 | T20 | Manual room-status edit requires an audit row and a reason; a manual `occupied` with no booking, or a manual `available` on a checked-in room, becomes a reconciliation exception | P/D | `update_room` + reconciliation | 4 |
| C-21 | T21 | Booking-charge void: authorisation, tenancy, actor + reason audit, and one agreed arity/parameter contract across desktop, POS and queued replay; implicit PUBLIC execute revoked while the `anon` transport is preserved | P | `delete_booking_charge` | -1 |
| C-22 | T22 | Turnaround writes: receptionist may report a room dirty, but may not clear it; both paths audited and included in the housekeeping role split | P | `start_turnaround`, `complete_turnaround` | 1 |
| C-23 | T23 | Offline intent policy: high-risk money actions are online-only or held for review when capture-time authority cannot be attested; held intents keep their original operation key and surface in the exception queue | P | Queue + reconciliation | 3 |
| C-24 | T1, T10, T12 | Independent key custody and a booking-linked issue/return register, with an emergency exception | P/D | Scoped key register RPC | 2 |
| C-25 | T1, T6, T14 | Lodge-controlled QR or contact to verify a receipt or report a missing receipt without a booking reference | D | Public intake and private owner inbox | 5 |
| C-26 | T6, T7, T14, T24 | Numbered front-desk cash receipts, provider-confirmed payment matching and independent deposit reconciliation | P/D | Receipt, payment and bank reconciliation contracts | 7 (cash pilot promoted to 2–3 where enabled) |
| C-27 | T1, T9, T10, T12, T18 | Immediate owner alerts on off-book occupancy, unlinked key issues and missed counts, with preserved evidence and independent resolution | D/C | Durable exception queue and server notification delivery | 2 |

---

## 7. Detailed design

### 7.1 Reconciliation v2 categories

Extend `financial-reconciliation-v1` to `v2`. Keep contract strictness: exact counts, bounded samples (≤50), explicit `complete`, version rejection on mismatch.

| Category | Semantics | Severity | False-positive guards |
|---|---|---|---|
| `physical_occupancy_variance` | Counted occupied ≠ expected occupied for a business date | critical | Ignore blocks/out-of-order; require a completed count batch |
| `unbooked_housekeeping_cycle` | Room entered a housekeeping cycle with no booking covering that night | high | Exclude maintenance tickets, day-use, moves, staff stay, group blocks |
| `cancelled_after_stay` | Booking cancelled/no-show where charges or housekeeping activity exist in the stay window | high | Exclude genuine cancellations before check-in date |
| `no_show_with_activity` | `no_show` with deposit retained and room activity | high | Exclude policy-defined retention |
| `backdated_posting` | `server_recorded_at − client_operation_at` exceeds tolerance | high | Separate tolerance for genuine offline windows; require queue continuity evidence |
| `self_approved_override` | Approver identity equals actor, **or** the approval could not be tied to an authenticated session | critical | None — fail closed |
| `rate_below_floor` | Effective nightly rate below plan floor without an approved override row | medium | Rate plans with intentional zero (comps) must be tagged |
| `deposit_missing` | Confirmed/checked-in booking with no deposit or guarantee beyond policy window | medium | House accounts, corporate ledger |
| `receipt_not_issued` | A gap in a consumed receipt sequence with no void or reason, or a receipt number referenced by no payment | medium | Only where the surface actually issues numbered receipts; non-cash methods per policy |
| `control_not_performed` | Night count missing, night audit forced, reconciliation not run in N days | critical | Configured N |
| `key_issued_without_booking` | Guest key issued without an eligible stay at handoff | critical | Distinguish documented service and staff issues |
| `guest_receipt_report` | Guest reports an unreceipted payment | high | Deduplicate and require review of the unverified report |
| `payment_settlement_mismatch` | Lodge-provider payment, allocation or settlement cannot be matched | high | Use settlement windows and account for fees and reversals |
| `cash_deposit_variance` | Cash receipts and handover do not reconcile to the bank deposit | high | Account for float, approved movements and deposit timing |

`control_not_performed` is the most important category. Silence must itself be an exception — otherwise disabling a control is the attack.

#### 7.1.1 Contract compatibility (v1 → v2)

This is a rollout constraint, not an optional nicety. Two hard-coded dependencies exist today:

- `prepare_financial_validation_report_v1` refuses any report whose `calculation_version` is not `financial-reconciliation-v1` (`20261005040000_luna_financial_validation_run_v2.sql:72-79`).
- The desktop rejects anything but `financial-reconciliation-v1` (`src/main/domains/finance.js:310, 681`).
- Reports and validation receipts are protected by update/delete triggers (`20261005040000…:50-53`), so old v1 receipts are permanent evidence and must remain verifiable.

Therefore:

- Add `financial-reconciliation-v2` as a **separate function** (`get_financial_reconciliation_v2`) rather than changing v1 in place. Keep v1 readable until no deployed client uses it.
- Version the validation contract alongside it: `prepare_financial_validation_report_v2` accepts v2 and still validates v1 receipts. Store `calculation_version` on every receipt.
- Rollout order: deploy server v2 → ship desktop that prefers v2 and falls back to v1 → switch reconciliation runs to v2 → retire v1 only after telemetry shows no v1 callers.
- Reuse the existing Financial Exceptions predicates where semantics match (`refund_without_approval`, `cancelled_unresolved`; `20260621160000…:104-135`). Do not ship a second detector that disagrees with the first.
- Add a regression test that a stored v1 report still validates after v2 ships.

### 7.2 Physical room count (C-01)

Data model (sketch):

```
night_audit_room_count_batches
  id, lodge_id, business_date, counted_by, started_at, completed_at,
  status ('open'|'submitted'|'abandoned'), total_rooms, notes
  unique (lodge_id, business_date)

night_audit_room_counts
  id, batch_id, lodge_id, business_date, room_id,
  counted_status ('occupied'|'vacant'|'blocked'|'not_counted'),
  source ('walk'|'front_desk_report'|'lock_log_import'),
  counted_by, counted_at, notes,
  revision int not null default 1,
  supersedes_id uuid null references night_audit_room_counts(id),
  unique (batch_id, room_id, revision)
  -- separate current-revision pointer keyed by (batch_id, room_id)
```

Rules:

- Store observations and corrections as append-only revisions with reason, actor and time. Maintain a separate current-revision pointer per batch and room. Lock that pointer and advance it atomically with the correction and stable retry receipt. Submitting or closing against a superseded revision requires review of the new revision.
- Submit a complete count only when each active room has an independent occupied, vacant or justified blocked observation. Record any `not_counted` reason and keep the batch incomplete with an exception.
- **Independence is part of the control, not advice.** Only `walk` or `lock_log_import` can satisfy batch completion. `front_desk_report` is recorded as advisory evidence and always raises a `count_from_suspect_source` exception; it never closes the batch. If the front desk is the only available counter, the count is evidence of a problem, not proof of occupancy.
- **Define one local cutoff** for "occupied tonight" (for example 23:00 property time, or after the last scheduled arrival) and store it on the batch. Without a cutoff, the same room can be legitimately occupied or legitimately vacant depending on when the count is taken.
- Expected occupancy splits into two buckets:
  - `in_house` — `checked_in` covering the cutoff. This is the comparison for `physical_occupancy_variance`.
  - `pending_arrival` — `confirmed` due that date but not checked in. Track separately. A pending-arrival room that is physically occupied is an exception, not a zero variance: either the guest arrived without check-in, or a different guest is in the room off-book.
- Both directions produce exceptions: occupied-not-expected (off-book suspicion) and expected-not-occupied (ghost booking, unrecorded early checkout, or a no-show that was never processed).
- Capability `night_audit.room_count` granted to `owner`, `manager`, `night_audit`. **Never** `receptionist`.
- The counter's identity is recorded and displayed on the exception. The control is only as good as the counter's independence — state this in the UI, not just the docs.
- Offline: count entry may queue, but submission and variance calculation are server-authoritative and refuse to run against stale booking data.
- **Night close binds to the count.** `close_night_audit` records the `count_batch_id`, the count revision/hash it compared, and the exception ids it reviewed. If a later correction supersedes a count row after close, the close is reopened or annotated; it is never silently left pointing at evidence that has changed.

UI: extend the existing night-audit surface. A room grid with three states, bulk "all remaining occupied/vacant", and a submit gate. Variance shown immediately on submit, before close.

### 7.3 Housekeeping hardening (C-03)

Enforcement must live in the RPC, not in the caller. Today the desktop gate is main-process-only and the PWA has none (§0.2).

- Apply the active session, lodge, capability and session-type checks in §8.1 inside each affected RPC.
  - **Do not use `_restaurant_require_capability`.** It gates on the `restaurant_accounting` feature and its capability allow-list only knows `accounting.*`; `housekeeping.manage` falls through to `false`, and its role array excludes `operations`, `receptionist` and `night_audit`. It would reject every legitimate caller. (`20260720010000_restaurant_accounting_ledger_foundation.sql:26-107`.)
  - **Do not use `_pos_user_has_capability`** either — it only knows `pos.*` (`20260618210000:87`).
  - Use the shipped `housekeeping.manage` policy for Phase -1 compatibility. Match current role defaults and supported overrides through a narrowly scoped server helper. The general lodge capability helper remains a later design option.
- **Keep the `anon` grant.** The desktop calls RPCs as `anon` with `x-boroko-session` (finding 18). Revoking `anon` breaks legitimate writes. Revoke the implicit `PUBLIC` execute, keep `anon, authenticated`, and enforce session + lodge + role inside.
- Capture `changed_by` (from the session, not a parameter), `changed_at`, `previous_status`.
- Write an audit row (`financial_audit_log` or a dedicated `room_status_audit` if the financial table is booking-scoped).
- In Phase 1 move reception to report-only after an authorised alternate is in place for existing lodges. Operations retains room-state controls.
- **Cover the turnaround workflow.** `start_turnaround` currently lets `receptionist` set `dirty`; `complete_turnaround` sets `clean`. Audit both, and decide whether reception keeps the "report dirty" action.
- Keep a migration path for existing tenants: flag affected accounts on upgrade rather than silently changing their access.
- Record reception's room issue as attributable evidence. An authorised operations user reviews it and applies any room-state change.

### 7.4 Roles and capabilities (C-06, C-10)

Proposed split. **This table describes Option B.** Option A (recommended, below) differs in exactly one row: front desk keeps `payments.record`. Read the row marked † against the chosen option, not against the table.

| Role | May | Must not |
|---|---|---|
| Front desk | create/edit booking, check-in/out, view folio | allocate/approve refunds, set housekeeping, approve anything. † take payment only under Option A |
| Cashier | receive payment, issue receipt, close shift | create bookings, change room status |
| Housekeeper | set `housekeeping_status` | any financial action |
| Night auditor | run checks, perform room count, close night | approve refunds/voids, force-close |
| Manager | approve refunds/voids/discounts/overrides, run reconciliation | approve own actions |
| Owner | configure controls, grant sensitive capabilities, review exceptions | be the only approver of own actions |

**Naming must be reconciled with the shipped model before building.** Actual app roles are `cashier, supervisor, receptionist, operations, finance, manager, admin, super_admin`. There is no `housekeeper` app role — `operations` owns `housekeeping.manage`. `owner` normalises to `admin` app-side while staying literal `owner` server-side (`src/shared/accessControl.js:675-690`). `night_audit` is a server role that normalises to `receptionist` app-side, which will silently under-grant if a UI relies on the normalised value. Existing night-audit caps are `night_audit.close/reopen/checks`; **`night_audit.force_close` and `settings.controls` do not exist** and must be created, not assumed.

Structural changes:

- Split `bookings.manage` into `bookings.create`, `bookings.edit`, `bookings.cancel`, `bookings.no_show`. Post-arrival cancel/no-show requires approval and a reason.
- Sensitive capability list, owner-grantable only: `payments.refund`, `bookings.cancel`, `bookings.no_show`, `housekeeping.manage`, `night_audit.force_close` (new), `settings.controls` (new). `payments.record` belongs on this list only under **Option B**; under Option A the desk keeps it by default and it is not owner-grantable.
- Deny by default. Capability changes are audited and surface on Control Health.
- Derive requesters and operators from their sessions and approvers from independently verified server evidence. `p_recorded_by` is already ignored in favour of `app_current_user_id()` on the payment/refund paths. Use the shipped `payments.refund` capability for booking refund authority. Preserve the POS PIN verification pattern, with a lodge-specific check for booking refunds. The POS capability allow-list does not grant booking-refund authority.
- Add separation of duties to the PIN path: `approver <> actor` on POS voids, refunds and discounts.
- Every money action bound to an attendance-linked session (reuse the POS till-operator-session concept; `app_sessions` already carries `user_id`, `role`, `session_type`, `token_hash`, `expires_at`). See §7.9 for the offline interaction.
- **[DECISION]** Option A (recommended): desk keeps `payments.record`, loses `housekeeping.manage`, plus shift cash-up. Option B: separate cashier role, desk never touches cash. B is stronger and a bigger change.

Note the limit honestly: none of this stops T1. It removes the *hiding* options and makes collusion visible.

### 7.5 Guest as independent witness (C-12)

**Not available today.** `guestMessaging` declares `sms`/`whatsapp` but has no provider adapter and correctly reports `not_configured`; the only working channel is email via local SMTP on the workstation (`src/main/domains/guestMessaging.js:11-70`). Desk-originated email is not an independent record — it can be suppressed on the same machine.

- Build requirement: a server-side sending path (Supabase function or service) with a real SMS/WhatsApp provider, so the guest's copy exists off-premises.
- Server sends booking confirmation and payment receipt on success. Never from the workstation, never coalesced by the client.
- Off-book means the guest has no confirmation; the guest becomes the detector.
- Requires consent capture and a fallback when no number is supplied (mark the booking as lower-assurance rather than silently skipping).
- Never mark "sent" without provider confirmation — the existing `not_configured` behaviour is the correct precedent.
- **[DECISION]** Provider, cost model, and whether this is included or an add-on.

### 7.6 Backdating detection (C-08)

- No canonical `client_operation_at` exists today. `queueOperation` stores `timestamp`, `_origin_device_id`, `_origin_user_id`, `_origin_lodge_id`, and the journal adds `payload_hash` — but there is **no sequence or `prev_hash` chain**. Legacy POS has signed journals; the lodge desktop queue does not.
- Add `client_operation_at` to every queued operation, and a server `server_recorded_at`.
- Online tolerance: minutes. Offline: replay is expected to be late, so instead flag **offline-originated operations that affect a business date already closed**, and operations whose queue continuity evidence is broken.
- Never allow a replayed operation to set or rewrite `created_at` on the server. Current lodge RPCs already use server `now()`; the gap is that replay time is indistinguishable from real time without `client_operation_at`.
- Store the queue chain (device id, sequence, prior hash) so a gap is itself evidence.
- The current POS void RPC timestamps the override on the server with `now()`. Apply the same rule to new evidence and retain claimed client time separately.

### 7.7 Control Health (C-14)

Owner-only page, one row per control on the register:

- Enabled / disabled / drifted (e.g., receptionist re-granted `housekeeping.manage`).
- Last performed (count, reconciliation, night close).
- Open exceptions by severity.
- Config changes in the last 30 days.

This is the anti-decay mechanism. Controls fail more often by being switched off than by being badly designed.

### 7.8 Randomised spot checks (C-15)

- The server samples the active room roster, including rooms shown as vacant and rooms without a booking. An independent observer records the result before seeing booking state. Compare expected and observed occupancy per room and observation time. Correlate key and turnaround evidence for short stays between checks.
- Separately, the server samples recorded bookings, weighted toward cash, discounts and rate overrides. A manager verifies presence, payment and rate.
- Result recorded; mismatch is an exception.
- Unpredictability is the deterrent. Do not publish the sampling rule to staff.

### 7.9 Session binding × offline replay (C-10, C-08, C-23)

An attendance-bound session cannot be validated server-side at replay time. This must be decided before Phase 3a, not during it.

**State the limit honestly: the server cannot prove authority at capture time.** `client_operation_at` is supplied by the client, so a compromised client can backdate it. Queue-chain integrity (`prev_hash`, sequence) raises the cost of tampering but does not make the claim authoritative. What the server can do is **attest**, not verify: confirm that the named session existed, was open at the claimed time, belonged to the named actor, and that the capability snapshot is internally consistent.

The tension: the desktop queue, the Manager PWA device queue and Legacy POS all allow work while offline. If "every money action carries a session identity" only means "the server checks a live session on arrival", replay fails closed and the lodge cannot operate during an outage. If it means nothing, T11 survives.

Recommended model:

- At **queue time**, capture `actor_staff_id`, `session_id`, `attendance_record_id`, `client_operation_at`, `device_id`, and the capability snapshot in the queued operation.
- At **replay**, verify available server-backed capture-time evidence scoped to actor, device, lodge and action. Treat the client timestamp and current role as context. Neither establishes historical authority.
- **Split actions into three classes** rather than flagging everything:
  1. **Online-only** — refunds, voids, cancels, no-shows, rate overrides, charge voids, night close. These have no safe offline mode.
  2. **Offline, apply and flag** — eligible ordinary payments, charges or check-in/check-out with verified authority and an open business date. Apply once. Flag unusual delay or clock drift for review.
  3. **Offline, hold for review** — any financial intent whose session, attendance or queue chain cannot be attested, or whose business date is already closed. Preserve the original operation key, do not apply, and surface it in the exception queue with a recovery path.
- Never re-key a held or failed intent. A new key creates a second financial effect.
- Show the held-intent count on Control Health and the owner digest.

**[DECISION]** Which actions fall into class 1 and class 3. This changes customer-visible behaviour during outages, so it is an owner-level decision. Record the result in `docs/OFFLINE_MATRIX.md`.

### 7.10 Night audit — what already exists (C-13)

Do not design C-13 as greenfield. `close_night_audit(uuid,uuid,text,boolean)` exists (`20260711190000_hotel_rates_night_audit_corporate.sql:359-457`) and already does most of the shape:

- Blocks when `v_has_critical` is true and `p_force` is false.
- Records `exceptions`, prevents double-close, writes `previous_business_date`/`next_business_date` and an `audit_pack`.
- Allows roles `owner, admin, manager, super_admin, night_audit`.
- Is online-only at the client (`src/main/domains/nightAudit.js`).

What is wrong, and what C-13 must change:

- **The critical block is effectively dead.** `run_night_audit_checks` emits `critical` only for `already_closed`, which `close_night_audit` short-circuits before the check. Everything else is `warning` or `info`. Until the room count emits a real critical, nothing blocks.
- **`night_audit` can force.** Force must be owner/admin, and a forced close must be recorded as its own exception. There is no `night_audit.force_close` capability today.
- **`p_closed_by` is caller-supplied.** Bind to the session (C-17).
- **Auto-no-show runs before close** (`:414-421`): overdue `confirmed`/`pending` become `no_show` with a `[NIGHT_AUDIT]` note. This is a real fraud surface (T3) and must feed `no_show_with_activity`, not be assumed benign.
- **`p_resolved_by` on exception resolution is caller-supplied**, and the block reads freshly recomputed checks rather than `night_audit_exceptions.resolved`.
- **No close snapshot.** The close does not record which count batch or exception set it reviewed. C-13 must bind the close atomically to `count_batch_id`, the count revision/hash, the roster snapshot and the exception ids resolved; a later count correction reopens or annotates the close.
- **Field bug:** `run_night_audit_checks` returns `'open_folios', v_in_house` (`20260711191000…:279`) instead of the open-folio count. Do not build on it.
- `control_not_performed` does not exist and is the mechanism that makes silence an exception (C-13 + §7.1).

### 7.11 Paid-balance reductions and audit deletion (C-18, C-19)

There are more ways to reduce a paid balance than the draft listed, and the most dangerous one is not the refund flow:

| Path | Who | Approval | Behaviour | Evidence |
|---|---|---|---|---|
| `update_booking_payment` with **any negative amount** | role list includes **`receptionist`** | **None** — no approver, no `payments.refund` server check; only `v_new_paid < 0` is blocked | Works on checked-in bookings; `p_type` is irrelevant to the sign check | `20260612193000…:1674-1795` |
| `record_booking_refund` | finance/manager/admin/super_admin | **None** — no approver parameter | Refuses `checked_in`/`checked_out`; only pre-check-in or cancelled | `…baseline…:9696-9818` |
| `approve_booking_refund` | finance/manager/admin/super_admin | Yes, but self-approval is possible and the approver is caller-named | Calls `record_booking_refund`; can cancel the booking and settle retained amounts | `20260625120000…:37-51` |
| `void_duplicate_event_payment` | finance/manager/admin/super_admin | No independent approver | Cash-neutral duplicate correction with amount caps and linkage checks | `20261111010000…:78-197` |
| `delete_booking_charge` | **anyone** | **None** | Voids a charge and reduces `charges_total`; no audit | See §0.1 |
| Customer-credit reversals | varies | Varies | Enumerate before claiming C-18 is complete | `20260620100000…` and related |

Phase -1 denies negative deltas outside an approved contract across payment types, makes the standalone refund primitive internal, and protects both exposed approval overloads. Bind approval to a persisted request, independently verified approver, lodge, booking, exact amount or retention terms, method and destination. Consume it atomically with the ledger effect and bind exact retries to the original operation key and payload. Keep any affected path closed until its safe contract is available. Phase 3a completes the cross-surface rollout.

Detection already exists but is not a block: the Financial Exceptions report emits `refund_without_approval` for negative payments with no approval row (`20260621160000…:104-126`). Two limits: it runs as a report, not at write time; and it only checks that *any* approval row exists for the booking, so one approval can be reused for several refunds. Tighten the predicate to match payment id, amount and time.

Adjacent details to settle before stacking controls:

- `delete_booking_charge` is a **void**, not a delete, and the live 3-arg function is the security hole in §0.1. The desktop calls the 4-arg form with different parameter names (`p_charge_id`, `p_expected_booking_updated_at`); if the live catalog is 3-arg, the desktop online void likely fails. Verify and reconcile the contract.
- Phase -1 requires a session-derived owner/admin actor and a server-verified test lodge within their scope before reset. Retain original financial audit evidence even when operational rows are removed. Append a separate reset event with actor, scope, time and reason. Disable the reset path wherever evidence preservation cannot be guaranteed.
- In Phase 3a, explicitly cover group refunds, customer-credit reversals and cash-neutral duplicate corrections. Reuse the existing duplicate-payment RPC guards. Set an explicit independent-approval policy for cash-neutral corrections alongside the policy for refunds that move money.

### 7.12 Manual room-status edits (C-20)

`update_room` (server, `app_require_lodge_role` manager/admin/super_admin) permits setting a room to `occupied` with **no booking**, and permits overwriting a checked-in room's status. It writes no audit row. `update_booking_status` derives the status from the booking and will later overwrite it, so between the two the room board and the ledger disagree — which is exactly the observation the owner made by walking the property.

C-20 requires: a reason on manual edit, an audit row capturing previous → new, and a reconciliation exception when a manual `occupied` has no live booking or a manual `available` conflicts with a checked-in booking. It should also gate on `rooms.manage` server-side, not only on a role list, so the app and the database agree on who may do it.

---

### 7.13 Lodge revenue controls (C-15, C-24–C-27)

**Key custody (C-24).** Assign physical keys or cards to a duty manager or security worker with an individual account. Record issues, returns and replacements against the lodge, room, time, actor and stay where known. Require an eligible stay for routine guest handoff. Allow an authorised emergency handoff with a reason and an immediate alert. Record staff and service access with its purpose. Scope key operations server-side, preserve their history and deduplicate retries. During outages use a numbered custodian register and record the original handoff time and reference on recovery. Review late or missing evidence. Lodges can start with existing keys.

**Guest reporting (C-25).** Publish a lodge-controlled QR code or contact at reception and in rooms. Allow verification using an unguessable receipt reference and minimal public output. Accept a missing-receipt report without either a booking or a receipt number. Send it to the private lodge-scoped owner inbox. Rate-limit intake, minimise collected details, and handle each report as an unverified lead. The channel must work independently of the posted-transaction notifications in C-12.

**Receipts and settlement (C-26).** For reception cash, assign a numbered receipt atomically with each authoritative collection. Reuse the number on retry and retain voids and gaps for review. During outages, use a separately numbered paper book and reconcile it one-to-one after recovery. Match provider-authenticated payments to the lodge, currency, amount and stay and reconcile settlements with fees, reversals and chargebacks accounted for. Match cash receipts and signed custody transfers to bank-confirmed deposits. An authorised reviewer independent of collection and deposit records the outcome. Show unavailable evidence as pending or unavailable. Post any necessary financial correction through the authoritative RPC.

**Owner alerts and protected follow-up (C-27).** Enqueue immediate alerts for independently observed occupancy without a stay, unlinked guest key issue or a required count missing its cutoff. Persist the original evidence, time and room where applicable. Deliver to an owner-controlled channel with durable retry, deduplication and visible delivery status. Link any later booking without clearing the alert or rewriting the original observation. Only an authorised reviewer independent of the flagged action can append a resolution and reason. Keep C-14's daily digest as a summary.

**Operational rollout.** A lodge can begin with an independent key register, independent room walks and, where cash is collected, numbered receipts checked against deposits. Record staffing, the emergency key handler and outage procedures before commissioning the app workflow.

---

## 8. Phasing

Ordered by value-per-risk. Each phase must ship with its control tests.

| Phase | Content | Rationale |
|---|---|---|
| **-1** | Contain the housekeeping and turnaround writes, secure booking-charge voids, close unapproved booking refunds and negative payment paths, and restrict test reset while preserving audit evidence (C-03, C-18, C-19, C-21, C-22) | Contain live exposure before redesign. Preserve the authenticated staff session carried over desktop transport and verify valid desktop, PWA and queued callers before rollout |
| 0 | Sign-off on role matrix, tolerances, **cash policy**, the offline-intent policy (§7.9) and the v1→v2 rollout (§7.1.1); complete the **[VERIFY]** list | Wrong assumptions here invalidate everything downstream. The cash and transport decisions belong here |
| 1 | Housekeeping hardening, remaining scope: role split, turnaround, PWA path (C-03, C-22) | Small, unblocks the tripwire signal |
| 2 | Introduce independent night count and vacancy spot checks, key register, immediate owner alerts and close snapshot (C-01, C-02, C-13, C-15, C-24, C-27) | Detect room use even with zero bookings and zero payments entered |
| 3a | Finish session/PIN-derived actor fields and independent approvals across balance-reduction and related override workflows (C-06, C-17, C-18) | Extend Phase -1 containment across all applicable clients and correction workflows |
| 3b | Role split and session binding, offline-intent hold policy (C-10, C-23) | Removes hiding options and binds money actions to a person and a session |
| 4 | Reconciliation v2: versioned contract, backdating, cancelled-after-stay, floors, deposit; room-status edit guard (C-04, C-05, C-07, C-08, C-20) | Turns the existing engine into a fraud detector without breaking v1 receipts |
| 5 | Guest notifications, guest receipt verification and missing-receipt reporting (C-12, C-25), plus existing sequence checks where applicable (C-11) | Independent guest evidence |
| 6 | Control Health, daily digest and booking-based spot checks (C-14, C-15) | Ongoing owner oversight |
| 7 | Front-desk cash-up, numbered receipts and independent provider/bank settlement reconciliation (C-09, C-26) | Promote cashier workflow to Phase 2–3 when reception keeps cash. Confirm provider, bank evidence and offline receipt procedure in Phase 0 |

---

### 8.1 Phase -1 technical decisions for a live rollout

These decisions govern Phase -1 where earlier examples describe a different sequence. The security boundary applies to every affected lodge. Configure later duties and workflows per lodge without disabling the server guards. Implement all authorised phases in one continuous pass. Use phase boundaries for dependencies and verification. Keep migration files ordered and separately reviewable, and submit them together in one final handoff. Continue independent implementation and disposable verification when another item needs a decision. A missing disposable database blocks database acceptance and production promotion. Continue drafting compatible migrations, implementing independently testable code, running available source and build checks, and preparing disposable tests. Mark database behaviour unverified until the checks actually run.

#### 8.1.1 Authorisation and installed-client compatibility

| Operation | Phase -1 server contract | Installed-client and queue behaviour |
|---|---|---|
| Room housekeeping | Require an active app session, resource ownership within that session's lodge, and the existing `housekeeping.manage` policy. Mirror the shipped role defaults and supported per-user overrides for this action. Validate allowed status and notes and audit actual transitions. | Keep the current wire contract and existing authorised desktop room workflows. Preserve reception access temporarily where the shipped policy grants it. Phase 1 moves reception to a report-only action after the replacement workflow and affected-lodge handover are ready. |
| Turnaround | Apply the existing start and complete role boundaries, validate the booking or turnaround state and the room's lodge, and record the actor and status transition atomically. Start and completion must each have a safe repeat result. | Preserve existing authorised workflows in Phase -1. In Phase 1, replace reception's dirty-state mutation with an attributable report that operations can act on. Preserve contact and recovery paths when a role is narrowed. |
| PWA | Derive session type from the server session. Lodge housekeeping is read-only in the current PWA page. Deny that PWA write at the server unless the preflight identifies a supported workflow that must retain it. Any approved compatibility exception must be action-, capability- and lodge-scoped and explicitly tested. Deny PWA sessions for charge void, refund settlement and test reset. Retain legitimate PWA housekeeping reads and unrelated operational actions. | Trace the existing direct helpers, queues and shipped entry points before cutover. A supported write discovered in preflight needs either an authorised compatibility path or an agreed replacement before the old workflow is withdrawn. |
| Booking-charge void | Use the same manager/admin/super_admin restriction as the current desktop entry point, with the existing owner mapping resolved explicitly server-side. Keep the authorised POS reversal path under its existing outlet, operator and approval checks. Use one internal mutation with stable lock order for booking and charge, authoritative totals and one audit event with before/after and actor. | Preserve a guarded compatibility endpoint for each verified installed signature. The known desktop and queued call uses named `p_charge_id` and `p_expected_booking_updated_at`. The current POS database caller uses the three-argument `p_id` form. Use unambiguous wrappers or a versioned endpoint plus wrappers. Move in-database callers and lock down the internal helper in the same reviewed change. Preserve the expected-version check and test PostgREST name resolution and queue replay. |
| Payment and refund | Preserve ordinary authorised positive collection, deposit and allocation workflows. Reject negative generic payment adjustments regardless of type unless they run through the approved correction contract. Move the raw refund mutation behind an internal, non-client-executable boundary. Both legacy approval overloads must converge on the secured policy or fail closed. | Keep existing online collections and currently supported offline payment replay. Keep offline refund requests as pending work. The old approval submission contains an approver ID without proof bound to the exact refund. Ship and validate a supported desktop approval path and a manager recovery route for old installations before switching off acceptance of that payload. Never accept an approver ID as the approval itself. |
| Test-data reset | Limit preview and execution to authorised administration with a session-derived operator and server-verified explicit test-lodge eligibility and scope. Apply the same scope to preview and execution. Preserve existing audit records and append a separate reset event. Protect evidence against indirect deletion through foreign-key cascades or triggers. | Preserve production lodge workflows. If the tool cannot prove the test target or preserve its evidence, disable execution and give the administrator a recovery message. A client flag, caller-supplied actor or confirmation phrase cannot establish eligibility. |

Revoke the implicit `PUBLIC` grant for affected exposed writes. Keep explicit `anon` or `authenticated` execution only for callers whose verified transport needs it, and enforce session, lodge and operation policy inside each wrapper. The desktop staff session and Manager PWA can both use the `anon` transport plus `x-boroko-session`. Use the validated app session and resource scope to distinguish them. Match actual installed roles, aliases, defaults and overrides. Where a capability is required, check it separately from the role list. Phase -1 must not introduce the later role split as a dependency. Restrict helper execution and pin the function search path.

#### 8.1.2 Approval, replay and audit

- **Refund approval.** Use the shipped `payments.refund` capability as the lodge-side permission. Verify the independent approver in the same guarded server workflow, using a second authenticated session or a server-verified PIN under the lodge policy. Bind approval to the persisted request, lodge, booking or group and affected members, original payment where applicable, exact amount and currency, retention and refund destination or method. Recheck authority and current booking/ledger state at settlement. A changed amount, method, destination, membership or incompatible financial state requires renewed approval. The requester and approver must be different people. Keep PINs out of queues, journals, receipts and logs.
- **Atomic settlement.** In one transaction, claim the stable idempotency key and canonical payload, lock affected records in a consistent order, consume the approval, write the authoritative ledger and audit changes, and record the result. A second execution with the same key and payload returns the authorised stored outcome. Conflicting payload reuse fails. Test cancellation, partial/group refunds and transfer to customer credit, including concurrent collection or correction and ambiguous acknowledgement. Historical refund rows keep their original evidence. For new refunds, match an approval to the exact payment or ledger operation in reporting.
- **Existing queues and receipts.** Preserve operation IDs, payloads, dependencies, local journals, pending requests and immutable report receipts. Retry under the existing verified scope and key. Respect the original optimistic version where supplied. A pre-upgrade item with insufficient proof or incomplete outcome goes to manual review with its original key and immutable evidence. Never make a new key for an ambiguous operation or silently convert a denied write into success. A confirmed result and a pending estimate remain visibly distinct.
- **No change to offline eligibility by default.** Preserve offline paths already supported by each surface. Hotel Folio financial writes remain online-only. A refund saved offline remains a request for approval. Recheck authorisation, tenancy and the stored intent during replay. Later expansion of offline eligibility requires its own decision, guardrails and acceptance.
- **Audit trail.** Record successful state changes and required approval evidence atomically. Charge voids change `voided_at` by update. The existing insert/delete audit trigger does not cover that update. Choose one authoritative audit write path and verify a void records one event even across retries. Check both direct and cascade evidence retention before a test reset can execute.

#### 8.1.3 Release order, evidence and migration review

1. **Inventory deployed contracts before drafting.** Capture read-only evidence for target identity, migration versions, function signatures and grants, relevant policies/triggers and supported clients. Trace desktop, PWA, POS, database-internal and offline-replay callers. Record the supported configuration and role cases using source and safe operational evidence. Catalogue findings and observed workflows separately. Use `docs/SHIP_READY_RUNBOOK.md` for release checks and verify the current migration tip independently.
2. **Separate compatible changes from cutover changes.** Keep new migrations additive and forward-only. Avoid editing applied history, dropping active signatures, destructive backfills or relying on a simultaneous fleet upgrade. Test a migration-only release against supported old clients wherever the migration is meant to be independently deployable. Validate new clients against older servers during rollout, with explicit feature availability and no unsafe fallback. Split grant/session containment that can ship compatibly from refund changes that need a coordinated client cutover.
3. **Stage across mixed versions.** Prepare the guarded charge-void wrappers and verify both client contracts and the internal POS path. For refunds, prepare the secure server entry point and updated client, prove the manager recovery path and plan a short coordinated cutover. Stage additive changes only through the same migration review gate. The additive stage alone does not close the legacy refund exposure. At cutover deny insecure legacy approval submissions with an actionable route to approved staff, while ordinary collections and permitted replay continue. If the replacement or staffed recovery route is unavailable, surface the exact blocked rollout decision for the release owner. An unsafe fallback is unavailable.
4. **Prove the batch on an identity-verified disposable database and supported builds.** Use two lodges, applicable outlets and distinct staff, manager and PWA sessions. Prove allowed workflows, denied anonymous and unauthorised sessions, cross-lodge denial, charge scope, manager independence, before/after audit, concurrent retries, conflicting keys, timeout after commit and recovery of pre-upgrade queued intents. Cover old client/new DB, new client/old DB for intended compatibility, then new client/new DB. Include failure and rollback of a partial group operation. Test clean installation and incremental application from the verified starting schema. Cover lock and statement impact on representative data, and rehearse forward recovery.
5. **Submit the completed migration set together for independent review before any migration goes live.** List and review each migration individually within that set. Provide the exact files, Git revision and digests, deployment order, changed signatures/grants/policies/triggers, affected versions and queues, disposable test evidence, known gaps, smoke checks and forward-recovery plan. Return the consolidated evidence and exact file paths or patch to the user, who will route them to the commissioning Codex review chat. The implementation environment requires no reviewer tool or connection. The implementation model does not approve its own migration or apply it to production. A reviewed file that changes must return for review. Production application and client publication require a separate explicit release authorisation. This gate applies to additive, corrective and later-phase migrations.
6. **At an authorised release, verify continuity and stop on regression.** Record the target and applied migration IDs, check the linked catalog, and use authorised read-only checks and approved operational smoke under the runbook. Watch supported front-desk payment and check-in, housekeeping, POS, refund and replay flows for errors, held items, latency or duplicate effects. If a release regresses, pause promotion, preserve queued work and use the reviewed compatible client fallback or forward migration. Never restore a known unsafe grant or mutation path. Record deployment status separately from local implementation and build status.

Local fixture option: on 2026-12-03 the existing commercial-catalog runner passed with the bundled PostgreSQL 17.6 runtime using a verified loopback-only temporary cluster. Reuse that isolation pattern for focused SQL fixtures when Docker is absent. The catalog run does not verify this programme or replace complete Supabase, PostgREST or installed-client acceptance.

Producer evidence for later phases follows the same gate. Before each phase, add the exact route or operator entry point, RPC/queue/report contract, data retention, server authorisation and rollout order for that phase. For C-27 designate a single lodge-scoped owner case surface with authorised links from Night Audit and any PWA alert. Keep v1 reconciliation and immutable validation receipts compatible throughout the v2 rollout.

---

## 9. Acceptance and test strategy

The mechanism that guarantees "the guardrails are actually there":

- `tests/controls/<control-id>.test.mjs` for every register row.
- **Positive test:** seed the fraud pattern, run the reconciliation RPC, assert the category fires with the expected severity and a resolvable sample.
- **Negative test:** seed legitimate data that *looks* similar (maintenance block, day-use, corporate ledger, genuine offline outage) and assert it does **not** fire. False positives get controls ignored, then deleted.
- **Meta-test:** enumerate the category registry in the contract and fail CI if any registered category lacks both tests. This is what stops future models from adding a category and skipping coverage.
- Authorisation tests: receptionist cannot perform count, cannot set housekeeping after the change, cannot approve own refund.
- Security tests for §0: an unauthenticated caller and an unprivileged authenticated caller both fail to change housekeeping and to void a booking charge, from the desktop **and** the PWA path. Assert the failure is in the RPC, not the caller.
- Transport test: a desktop-style call (`anon` role + valid `x-boroko-session`) still succeeds after the fix; the same call without a session fails. This is the regression test that stops someone "fixing" security by revoking `anon` and breaking the desktop.
- Turnaround tests (C-22): receptionist cannot set a room `clean` through `complete_turnaround`; the `dirty` path is audited; both paths appear in the role matrix.
- Charge-void tests (C-21): voiding writes an audit row with actor and reason; `charges_total` changes in the same transaction; an unauthenticated call fails; desktop, POS and queued replay all use one arity/parameter contract.
- Approval-identity tests: a manager cannot record an approval under another user's id, and `p_approved_by` cannot override the session identity.
- Refund-path tests (C-18): a receptionist cannot post a negative amount of **any** `p_type` through PostgREST, including on a checked-in booking; `record_booking_refund` cannot be called without the approval contract; POS void rejects `approver = requester` once SoD is added.
- Reset test (C-19): reject unauthorised and cross-lodge resets, reject non-test lodges, and verify original audit evidence survives an authorised reset with a separate reset event.
- Night-close tests (C-13): force requires owner/admin and is recorded as an exception; a physical-count critical blocks; auto-no-show is captured as `no_show_with_activity` input; the close stores the count batch/revision and reopens when a correction supersedes it.
- Count-independence tests (C-01): a batch completed only from `front_desk_report` is rejected or raises a critical; `pending_arrival` and `in_house` are compared separately; the cutoff is stored and enforced.
- Reconciliation compatibility tests (C-02, §7.1.1): a stored v1 report still validates after v2 ships; a v2-aware client falls back to v1 when the server has not upgraded; category counts match between the desktop and server contracts.
- Idempotency tests: count submission and offline replay produce one effect with a stable operation key; a held intent does not duplicate after retry.
- Offline tests: count entry, late replay, and a closed business date each behave as specified; class-1 actions are refused offline, class-2 actions apply and flag, class-3 actions are held with their original key.

---

### Off-book stay acceptance

- **Incident test:** A guest pays cash and gets a room. Reception records neither booking nor payment. A key custodian's unlinked handoff or an independent occupied-room observation creates a room-specific owner alert even with empty booking and payment ledgers. A later booking links to the case, and the original evidence and open status survive until independent review.
- **Key and room checks:** An authorised linked issue passes, an emergency issue records reason and alerts once on retry, and a service issue retains its purpose. Cross-lodge actions fail. A room with no booking can be selected and evaluated without booking state visible during observation.
- **Guest and cash checks:** A report can reach the owner without a booking reference. Wrong-lodge receipt lookups expose no guest details. Receipt retries issue a single number. Unmatched payment, missing number and short deposit surface separately. Valid float and settlement timing do not create false variances.
- **Alert and recovery checks:** Test a missed count, provider delivery failure/retry, duplicate observation, an unauthorised attempt to resolve and replay of an offline key entry. The case remains visible while delivery is pending. A financial intent lacking capture-time authority is held with its original key and has no ledger effect.

---

## 10. Additions to the definition of done

For any future change touching bookings, payments, occupancy or housekeeping:

- Add or update the relevant control-register row.
- Add the reconciliation category if money or occupancy can be hidden.
- Answer in the PR: "what can one operator do with this screen to hide revenue?"
- Capability and tenancy enforced server-side, not in the renderer.
- Control Health reflects the new control's existence.

---

## 11. Non-software dependencies

State these to the owner explicitly:

- Physical count only works if the counter is not the suspect.
- Door-lock/CCTV evidence requires hardware.
- Segregation of duties requires more than one person on shift.
- Daily owner reconciliation (five minutes) is the cheapest control of all and cannot be delegated to the product.

---

## 12. Open questions for reviewers

1. Is the physical count mandatory nightly, or randomised weekly? Nightly is stronger; weekly is more sustainable in small lodges.
2. Who may count — owner/manager only, or night auditor? What is the collusion threshold?
3. Tolerance values for online and offline backdating.
4. Which lodges permit reception cash, and what staffing and bank evidence can each support? Record the policy and rollout in Phase 0.
5. Is there guest SMS consent, a provider, and a budget per message?
6. Should Control Health be owner-only or also manager-visible?
7. Does `financial_audit_log` need hash chaining on the Supabase side, matching Bar's signed journals?
8. Which owner-controlled channels and per-lodge escalation intervals should C-27 support? Critical occupancy, key and missed-count alerts are immediate. The daily digest summarizes outstanding cases.
9. Is `rooms.status` ever set manually for legitimate reasons? If so, that path also needs audit and a reconciliation guard.
10. Day-use / hourly stays: `pool_day_use` is the source. Can an hourly stay hide an overnight stay, and does it ever create a folio?
11. Multi-property: count UX per property, and whether a count can be delegated.
12. Data-protection position for guest messaging and for retaining count/exception evidence.
13. Which actions are class 1 (online-only), class 2 (apply and flag) and class 3 (hold for review) under §7.9, and is that acceptable during an outage?
14. Should the live `PUBLIC`/`anon` grants on `update_room_housekeeping` and `delete_booking_charge` be treated as an incident to disclose to affected tenants, or as an internal fix?
15. How should the proposed role/capability names map onto the shipped set (`cashier, supervisor, receptionist, operations, finance, manager, admin, super_admin`), given `owner→admin` and `night_audit→receptionist` normalisation? Should `night_audit` get a real app role before any session-binding work?
16. Does any tenant currently rely on `receptionist` holding `housekeeping.manage`? Determines whether C-03 needs an upgrade notice.
17. Which existing receipt sequences are in use for C-11? Choose the separate front-desk cash numbering, provider and bank evidence arrangements for C-26 in Phase 0.
18. Can the desktop be migrated from `anon` + `x-boroko-session` to a real `authenticated` JWT, and on what timeline? Until then, all grant changes must preserve the `anon` transport.
19. Should the desk be able to void a booking charge at all, or should that be manager-only / POS-only after C-21?
20. What is the count cutoff, and who is allowed to submit an independent count? If only the front desk is on shift, does the count still count?
21. Which offline financial intents are held (class 3) rather than applied-and-flagged? Who reviews the hold queue, and how quickly?
22. What telemetry and supported-client evidence permit retirement of the v1 endpoint? Preserve verification of existing v1 validation receipts.
23. Which eligible test lodges still need reset, and what storage will preserve original audit evidence when the associated operational rows are removed?

---

## 13. Evidence index

Files read to produce section 3:

- `src/main/domains/finance.js` (274-284, 307-374, 681)
- `src/main/domains/bookings.js` (36-38, 479, 585-598, 1785-1787, 2067-2090, 2518-2564)
- `src/main/domains/authClients.js` (24-36, 73)
- `src/main/domains/pool.js` (60-71)
- `src/main/domains/rooms.js` (237-264)
- `src/main/domains/operationalLog.js` (238-258)
- `src/main/domains/guestMessaging.js` (11-70)
- `src/main/domains/nightAudit.js` (42-119)
- `src/main/domains/health.js` (118)
- `src/main/index.js` (7402-7403, 16125-16192)
- `src/shared/accessControl.js` (107, 191-193, 357-380, 675-690)
- `src/renderer/src/components/Rooms.jsx` (26)
- `manager-pwa/src/lib/api.js` (92-103, 907-911, 2025)
- `manager-pwa/src/lib/supabase.js` (8-21)
- `supabase/migrations/20260711191000_hotel_rate_night_audit_overload_repair.sql` (126-296)
- `supabase/migrations/20260711190000_hotel_rates_night_audit_corporate.sql` (359-457)
- `supabase/migrations/20260625120000_booking_refund_to_customer_credit.sql` (4-51)
- `supabase/migrations/20260526101632_baseline_20260526_remote_schema.sql` (1758-1763, 1892-1929, 2051-2081, 7223-7239, 9696-9818, 10008-10126, 10962-10999, 11533-11627, 12703-12723, 16022-16027, 18715, 18722)
- `supabase/migrations/20260612193000_legacy_pos_database_contract.sql` (1674-1795)
- `supabase/migrations/20260618210000_pos_financial_contract_final.sql` (87, 136-190)
- `supabase/migrations/20260705107000_housekeeping_command_center.sql` (112-139)
- `supabase/migrations/20260711161000_database_lint_gate_repair_pass2.sql` (226-251)
- `supabase/migrations/20260720010000_restaurant_accounting_ledger_foundation.sql` (26-107)
- `supabase/migrations/20260703180500_…` (344-440) — `update_room` manual status
- `supabase/migrations/20261005040000_luna_financial_validation_run_v2.sql` (50-79)
- `supabase/migrations/20261005060000_luna_pos_void_intent_exact_replay.sql` (1-139)
- `supabase/migrations/20260621160000_fix_financial_exception_orderby.sql` (104-135)
- `supabase/migrations/20260621170000_customer_credit_event_reschedule_repairs.sql` (1-39)
- `supabase/migrations/20261111010000_lodge_cash_neutral_duplicate_payment_voids.sql` (78-197)
- `supabase/migrations_archive/2026-05-26-pre-baseline/20260326_room_rpcs.sql` (102)
- `supabase/migrations_archive/2026-05-26-pre-baseline/20260425_test_data_reset_tool.sql` (317-318)
- `build/bar-local-server/server/db/migrations/0086_atomic_cashup_handover.sql`, `0087_blind_cashup_query_projection.sql`

---

## 14. Related documents

- `AGENTS.md` — financial rules, guardrails, definition of done.
- `docs/ARCHITECTURE.md` — application surfaces and execution paths.
- `docs/OFFLINE_MATRIX.md` — which mutations are online-only.
- `docs/FINANCIAL_SOURCE_COVERAGE_MATRIX.md` — authoritative financial sources.
- `docs/ACCOUNTING_RPC_AUTHORIZATION_MATRIX.md` — capability patterns to follow.

---

## 15. Review log

### Round 1 — 2026-12-03 (external model review, applied)

| # | Claim | Verdict | Disposition |
|---|---|---|---|
| 1a | `unique (batch_id, room_id)` contradicts "corrections are new rows" | Valid | Fixed in §7.2 — `revision` + `superseded_by` + partial unique index |
| 1b | Phase 6 digest has no register row, breaking §6's rule | Valid | Folded into C-14 |
| 2 | T8 asserts self-approval is unchecked while §3 lists it as unverified | Valid, **claim confirmed true** | Verified in `approve_booking_refund`; moved to resolved list and stated as fact |
| 3 | PWA calls the RPC directly with no capability gate; enforcement is main-process-only | Valid, **and worse than claimed** | Promoted to §0 urgent pre-work; added the possible `anon` grant as a separate verify |
| 4 | C-03 should reuse `_restaurant_require_capability`, not invent a helper | Valid | §7.3 named both helpers — **superseded in round 2**, which showed the restaurant helper cannot accept `housekeeping.manage` |
| 5 | `receipt_not_issued` may duplicate `invoice_gaps` | Partly valid — receipts and invoices are separate sequences, so not a duplicate | C-11 narrowed to existing sequences and made conditional; `[VERIFY]` added for whether the desk issues numbered receipts at all |
| 6 | Phase 7 cash-up should be promoted because the incident was cash | Valid challenge, **reasoning is wrong** | Decision moved to Phase 0 and promoted conditionally. Corrected the record: cash-up catches T6/T7, not T1 — an unrecorded stay has no expected cash to be short of |
| 7 | C-10 × offline replay is underspecified | Valid | New §7.9 with a recommended capture-and-flag model and an explicit online-only decision |

New findings raised during this review, not in the original review:

- **T15 / C-17:** `p_approved_by` is a caller-supplied parameter, so approval identity can be asserted as another user. Worse than self-approval and previously unrecorded.
- **§0:** possible `anon` execute grant on `update_room_housekeeping` — would make the write reachable without a session.

### Round 2 — 2026-12-03 (external model review, verified against the linked project, applied)

The reviewer checked the updated plan against the tree **and** the linked project `oicgpknsmtvcsjacymum` read-only. Live-DB claims below are that reviewer's findings, recorded as evidence pending an independent re-run before Phase -1 ships.

| # | Claim | Verdict | Disposition |
|---|---|---|---|
| R1 | `_restaurant_require_capability(p_lodge_id, 'housekeeping.manage')` cannot work — the helper is feature-gated to `restaurant_accounting` and its allow-list only knows `accounting.*` | **Valid — an error introduced in round 1** | §0, §7.3 and C-03 now forbid it and name `app_require_lodge_role` or a new lodge `app_require_capability` |
| R2 | The `anon` execute grant is live, not historical | Valid, verified live (PUBLIC + anon + authenticated + service_role + postgres) | §0 upgraded from `[VERIFY]` to confirmed; fix widened to `revoke … from public, anon` |
| R3 | Approval RPCs never bind `p_approved_by` to the session or to `p_requested_by`; `verify_refund_approver_pin` does not exclude the current user and is client-called | Valid, verified live | C-17 widened from one field to every actor field; both `approve_booking_refund` and `approve_pos_void_with_pin` cited |
| R4 | `record_booking_refund` and negative `update_booking_payment` bypass approval entirely | Valid | T16, T17 + C-18; new §7.11 |
| R5 | `financial_audit_log` is client-append-only but not server-append-only; `reset_test_data` deletes from it with no role check; no hash chain | Valid, verified live | T19 + C-19; §7.11 |
| R6 | PWA housekeeping path is ungated and does not call `app_reject_pwa_financial_mutation` | Valid (already found in round 1) | Recorded in §0; flush line corrected to `:2025` |
| R7 | C-11 needs a receipt-consumption check — `get_next_receipt_number` may not be called at all | Valid | C-11 stays conditional; question 17 and the `[VERIFY]` list |
| R8 | C-12 "guest witness is available" is overstated — no SMS/WhatsApp adapter exists | Valid | §3 finding 10 and §7.5 rewritten; downgraded from "available" to "build" |
| R9 | `rooms.status` can desync via `update_room`, not only via booking derivation | Valid — original finding 13 was understated | T20 + C-20; new §7.12 |
| R10 | C-13 is partly already built in `close_night_audit` | Valid | New §7.10; C-13 narrowed to the real gaps (`critical` is dead, `night_audit` can force, force unrecorded, `p_closed_by` caller-supplied) |
| R11 | Proposed role/capability names do not match the shipped set | Valid | §7.4 naming paragraph; question 15 |
| R12 | §7.4's matrix contradicts its own Option A recommendation | Valid — internal inconsistency | Table relabelled as Option B with the one differing row marked † |
| R13 | `delete_booking_charge` 3-arg vs 4-arg arity mismatch | Valid, reviewer-verified | Noted in §7.11 as a prerequisite |
| R14 | `close_night_audit` auto-marks no-shows; forced close is not recorded as an exception; `p_*` actor fields are caller-supplied | Valid | §7.10; feeds T3, C-04 and C-13 |
| R15 | `run_night_audit_checks` returns `'open_folios', v_in_house` | Valid | Recorded in §3 and §7.10 as "do not build on it" |
| R16 | `created_at` cannot be forged on lodge paths, but no `client_operation_at` exists and the desktop queue has no `prev_hash` chain | Valid | §7.6 rewritten; C-08 unchanged in intent |

Disagreements and limits:

- The reviewer's "not implementation-ready" verdict is accepted for the **evidence** layer, not the design. The three-axis diagnosis, control register and phasing stand.
- R2, R3 and R5 are live-database findings attributed to the reviewer's read-only session. This plan did not independently re-run `supabase db query`. Re-confirm with `information_schema.routine_privileges` and `pg_get_functiondef` before shipping Phase -1.
- Round 2 restates round 1's conclusion on cash-up: it catches T6/T7, not T1. No change.
- Nothing here alters the honest framing. These fixes close bypasses and make hiding harder; none of them sees a room.

### Round 3 — 2026-12-03 (external model review, source-verified here, applied)

Round 3 was source-checked against the working tree in this session. Live-catalog claims could not be re-run (see limits).

| # | Claim | Verdict | Disposition |
|---|---|---|---|
| S1 | `delete_booking_charge` is an unauthenticated `SECURITY DEFINER` void with no role, session, tenancy or audit check, and it reduces `charges_total` through a trigger | **Valid and urgent.** Confirmed: 3-arg body at `20260711161000…:226-251`; trigger at `…baseline…:10962-10993, 18715`; audit trigger ignores `UPDATE` at `:18722` | New §0.1, T21, C-21. Promoted to Phase -1 |
| S2 | The desktop calls RPCs as `anon` with `x-boroko-session`, so round 2's `revoke … from anon` would break every desktop write | **Valid — corrects round 2.** `authClients.js:24-36, 73`; `app_current_user_id()` at `…baseline…:1758-1763, 1892-1908` | §0 rewritten around `revoke … from public` only; `anon` transport preserved; in-function session + lodge + capability check required. New finding 18, question 18 |
| S3 | The `start_turnaround` path lets reception set `dirty` outside the proposed split | **Valid.** `20260705107000…:112-139`; `complete_turnaround` excludes reception but neither audits | §0.3, T22, C-22; C-03 widened to cover both turnaround RPCs |
| S4 | `update_booking_payment` reduces `amount_paid` on **any** negative `p_type`, on checked-in bookings, and includes `receptionist`; `record_booking_refund` has no approval; `reset_test_data` deletes `financial_audit_log` with no role check | **Valid.** `20260612193000…:1674-1795`; `…baseline…:9696-9818, 10008-10126`; grant to `authenticated` at `20260425_test_data_reset_tool.sql:317-318` | §7.11 rewritten as a path table; C-18 widened to every reduction; T17; Phase 3a split out |
| S5 | Reconciliation v1 is hard-coded in the validation RPC and the desktop, and stored reports/receipts are immutable, so a v2 upgrade is a coordinated rollout | **Valid.** `20261005040000…:50-79`; `finance.js:310, 681` | New §7.1.1 contract-compatibility subsection; C-02 now names `financial-reconciliation-v2`; compatibility test added; question 22 |
| S6 | Round 2 mischaracterised POS voids: the latest RPC derives the requester from the session and verifies the PIN server-side; the real gap is only `approver ≠ actor` | **Valid — corrects round 2.** `20261005060000…:52-56, 104-109`; `_pos_validate_pin_internal` at `20260618210000…:136-190` | Finding 22 added; §3 resolved list, C-06 and §7.4 corrected to reuse the POS pattern instead of inventing a mechanism |

Design criticisms raised in round 3 and accepted:

- **The front desk must not satisfy the count.** §7.2 now requires `walk` or `lock_log_import` for batch completion; `front_desk_report` is advisory and raises `count_from_suspect_source`.
- **Compare at a defined cutoff, room by room, and split pending arrivals from in-house.** §7.2 now stores the cutoff and separates `in_house` from `pending_arrival`.
- **The close must snapshot what it reviewed.** §7.2 and C-13 now bind `count_batch_id`, count revision, roster snapshot and reviewed exception ids to the close, with reopen-on-supersede.
- **Offline replay cannot establish historical authority from a client timestamp.** §7.9 rewritten: twelve lines of "capture and flag" became an explicit attest-vs-verify distinction plus a three-class action policy (online-only / apply-and-flag / hold) and C-23.

Verification notes on the review itself, recorded for honesty:

- The original audit reported 84 passing focused checks plus the financial-integrity script. Round 3 did not rerun those checks. The disposable SQL suite was blocked.
- The reviewer's disposable SQL suite was blocked because `LUNA_REMEDIATION_TEST_DB_URL` was not set, so the live checks were catalog metadata (existence, signature, grants), not execution of the fraud paths.
- Consequently S1's *severity* is proven by reading the body **and** the trigger chain, not by a demonstrated exploit. That is still sufficient to ship a fix; it is not sufficient to claim a breach occurred.

### Product-wide additions — 2026-12-03

Integrated the original audit and added room-inventory spot checks, independent key custody, guest reporting, payment and deposit matching, immediate alerts and protected resolution. Added an acceptance test for an occupied room with no booking or payment entry. The revision is a design update.
