# Revenue Integrity — consolidated disposable handoff

**Status: NOT APPLIED. NOT PRODUCTION-READY. No independent review or release authorisation.**
No production migration, live-data change, hosted `db push`, deployment, publication, provider activation, or SMS occurred. No production project was touched. Fast/local disposable, fresh real-schema, and full ordered local PostgreSQL 17.6 tests; hosted disposable is read-only checked. Full ordered hosted acceptance not run.

## Ordered migration set

Apply in this order, once, after independent review, backup, disposable replay of the complete ordered repository history, reconciliation of migration history, and explicit release authorisation. **Do not `migration repair`, `db pull`, reset, or overwrite history.**

| # | Exact file | SHA-256 |
|---:|---|---|
| 1 | `supabase/migrations/20261203120000_ri_phase_minus1_app_capability.sql` | `599458b2aafd3e28c72eac00e51ca864480e4b6e7f50b9db2c463421a32a19ef` |
| 2 | `supabase/migrations/20261203120100_ri_phase_minus1_housekeeping.sql` | `13245d11b6658ac745346fb5424f0cf481aa77489734dd8b5c1b6fed3e2ed7d3` |
| 3 | `supabase/migrations/20261203120200_ri_phase_minus1_charge_void.sql` | `a1fe8488fceaff922df35e6cea3d05795162ee51ec7e2eb7e9b6ac927ac0bc54` |
| 4 | `supabase/migrations/20261203120300_ri_phase_minus1_pos_void_internal.sql` | `d375d3a308249a1393ca99ab253bf5725e7efccc27dca833bb18ab07269b37d3` |
| 5 | `supabase/migrations/20261203120400_ri_phase_minus1_c18_record_booking_refund_internal.sql` | `80774b549b0746a091c26add0417125837dbd7cb4b2cb6de92ba05b6e7b7798c` |
| 6 | `supabase/migrations/20261203120500_ri_phase_minus1_c19_reset_test_data.sql` | `ebcbadb9e700e8edc19900b258318129a3083227152b999555b4c7a9a7787baa` |
| 7 | `supabase/migrations/20261203120600_ri_phase_minus1_c18_update_booking_payment.sql` | `0ccea7cc81da6cafd73f26292d23d07b8fd5d2f5b2432f394046b245d2abd467` |
| 8 | `supabase/migrations/20261203120800_ri_phase2_c24_manual_key_register.sql` | `f29a1ef2bf110473c085877e715e69eb695f21a4bcbcd6b20bb2f3c647a53b68` |
| 9 | `supabase/migrations/20261203120900_ri_phase_minus1_c18_approve_booking_refund.sql` | `bf6f3d50a3abaef0dd942d9ef2917ec355db6442205b364877e53b898170241f` |
| 10 | `supabase/migrations/20261203121000_ri_phases0_7.sql` | `b2b1728a69097baecf6a40092f83685d61a3c9f470f91d091e7de1189651de5` |
| 11 | `supabase/migrations/20261204101000_ri_phase3a_adjacent_balance_reductions.sql` | `4174e0b08208053858c3685eb4ffd3f479067554d624ca0cc4aaaf2e785c4c8c` |
| 12 | `supabase/migrations/20261204102000_ri_c20_manual_room_status_guard.sql` | `15e48cd19a8b2b24162d82ea97def2a0279c2e94448b6b465259c34189eaecde` |
| 13 | `supabase/migrations/20261204103100_ri_c24_append_only_key_register.sql` | `7aa4ecbec6a4271ecddf4aa16c0d49ec6b20e66043e5947212e0a41faa8dce48` |
| 14 | `supabase/migrations/20261204104000_ri_phase4_reconciliation_events.sql` | `dd565fd80465baa4c46e68fddd10e5712b14f8c0452f8242298f0633afea462e` |

Digests above are recomputed after final edits. Recompute before release. Non-migration artifact `supabase/functions/ri-whatsapp-send/index.ts`, SHA-256 `1008e63cda8dbcd8cd38fc9eed0bbc3b00f21d82cc1d18a4cbd910e1ef447012`; **not deployed**. Phase docs/tests are separate.

## Changed contracts by migration

1. **120000 capability:** `app_normalize_app_role`, `app_user_has_capability`, `app_require_capability`, `payments.refund`, `payments.record` in later phase; `housekeeping.manage`; `night_audit.force_close`; `settings.controls`; new `room_status_audit`. Revoke PUBLIC; retain transport + in-body auth. `payments.refund` includes independently authorised finance/manager/admin/super_admin subject to overrides.
2. **120100 housekeeping:** `update_room_housekeeping`, `start_turnaround`, `complete_turnaround`; active session/lodge/capability/PWA; validated transitions; actor; atomic audit; safe repeat; preserve Manager PWA `housekeeping.manage` within policy.
3. **120200 charge void:** guarded `delete_booking_charge` 3-arg `p_id` + installed 4-arg `p_charge_id,p_expected_booking_updated_at`; no arity ambiguity; `_void_booking_charge_internal`; manager/admin/super_admin/owner; session/tenancy/PWA; `charge_deleted`; expected version; original key replay; preserve queued `p_id` and `p_charge_id`; no signature removal.
4. **120300 POS void:** `apply_pos_void_with_pin` rewired to protected `_void_booking_charge_internal`; server PIN; requester/approver separation; preserve event/stock handling and receipt replay; no change to Bar/Legacy POS separate contracts.
5. **120400 raw refund:** `record_booking_refund(uuid,uuid,numeric,text,text,uuid,text)` no longer client-executable; PUBLIC/anon/authenticated revoked; service_role only; internal SECURITY DEFINER callers retain compatibility. **Independent approval boundary is migration 9.**
6. **120500 reset:** `reset_test_data(uuid,text,integer,text,text,uuid)` active owner/admin + lodge + test mode + PWA rejection + confirmation + modes; session actor; p_triggered_by ignored; original `financial_audit_log` immutable; append-only UPDATE/DELETE/TRUNCATE; separate `lodge_reset_event`; retain `test_data_reset_audit`; PUBLIC revoked, `anon`/`authenticated` retained. Other deleted operational rows are not original audit.
7. **120600 payment:** `update_booking_payment(uuid,uuid,numeric,text,text,text,uuid,timestamptz)` rejects negative p_amount across all types; no paid reduction; preserve role/lodge/PWA, key, expected version, replay; session actor. Later-phase migration adds payments.record.
8. **120800 C-24:** `lodge_key_register_events`, `record_lodge_key_event`; manual issue/return/replacement/staff/service/emergency/report; server actor; lodge scope; original key dedup; no hardware. Existing C-24 schema is preserved.
9. **120900 C-18:** **both** `approve_booking_refund` 9-arg and 10-arg installed signatures retained; no new exposed overload; `_approve_booking_refund_internal` non-client; `verify_refund_approver_pin` hardened + `refund_approval_challenge`, `refund_pin_attempts`, `refund_approval_requests`; `app_user_has_capability_for_user`; independent PIN-bound approval; active lodge; `payments.refund`; approver != requester; recheck at settlement; atomic `_claim_financial_operation` + row lock + challenge consume + `record_booking_refund` + ledger + audit; same-key replay + conflicting payload; original customer-credit transfer + output. PUBLIC revoked, `anon` retained. Adjacent paths hardened in migration 11; group refunds remain outside this adjacent migration; offline unverified refunds held.
10. **121000 phases 0-7:** `ri_*` tables/RPCs; `app_user_has_capability` extended; `update_booking_payment` adds `payments.record`; accounts-office scoping; C-01/C-02/C-03/C-04/C-05/C-07/C-08/C-10/C-11/C-12/C-13/C-14/C-15/C-17/C-18/C-23/C-24/C-25/C-26/C-27 records/contracts as listed in `docs/REVENUE_INTEGRITY_PHASE0_7.md`; `ri_close_night_audit` safe wrapper + `ri_night_audit_close_snapshot`; `ri_run_reconciliation_v2` **adds** `financial-reconciliation-v2`, v1 untouched; `not_configured`; C-09/C-26 disabled. **Not every control is complete; pending flags remain.**
11. **20261204101000 C-18 Phase 3a adjacent reductions:** `ri_approval_challenge`, `ri_verify_independent_approval`, `_ri_consume_independent_approval`; independent PIN + active `payments.refund`; preserve `payments.refund`-capable finance requester + existing prepayment capability/entitlement/reason; bound capability + original key + exact payload; recheck at settlement; atomic subtransaction rollback; exact original-key replay no second approval. Preserve **`refund_customer_credit` 9-arg**, **`reverse_customer_credit_entry` 5-arg**, **`void_duplicate_event_payment` 7-arg**; originals internal revoked; original `success=false` retained for `void_duplicate_event_payment`; `payments.refund` added; customer-credit original prepayments behavior retained; `anon` retained. **Full prepayment-schema runtime acceptance not run in reduced disposable fixture.**
12. **20261204102000 C-20:** preserve `update_room(uuid,uuid,jsonb,timestamptz)`; `_update_room_original` internal revoked; `rooms.manage`; reason + stable operation key + session actor + PWA; atomic `room_status_audit`, `ri_manual_room_status_event`, `manual_room_status`, `ri_owner_case`; `occupied` no-stay + `available` checked-in conflicts; retry rechecks; `ri_set_capability` includes `rooms.manage`; original maintenance output retained.
13. **20261204103100 C-24:** preserve `record_lodge_key_event(uuid,jsonb)`; unique nonblank per-lodge operation key; exact replay + conflicting-payload rejection; session-derived active actor; lodge/room/stay scope; eligible booking-linked stay for routine `issue`/`replacement`, stay-linked `return`; emergency reason; durable append-only `ri_owner_case` alert on emergency; original payload retained; concurrent duplicate insert `ON CONFLICT` + replay verification; `ri_c24_append_only`; append-only UPDATE/DELETE/TRUNCATE; manual register unchanged. Legacy null-key history remains readable but new keys are mandatory. Outage paper-register reconciliation and late-evidence scheduling remain pending.
14. **20261204104000 Phase 4:** original `ri_run_reconciliation_v2` retained internally as `_ri_phase4_original_reconciliation_v2`; public signature unchanged; populate `backdated_posting`, `offline_replay_after_close`, `deposit_unreconciled`, `rate_below_floor`; preserve all existing categories incl `manual_room_status`, `critical_count`, `checks_passed`, `v1_unchanged`. Backdating uses payment `paid_at` vs `created_at` + offline original-client vs server capture with configured grace; offline uses original key + night-close evidence; deposit uses `deposit_amount`, `deposit`, refund/`retention_fee`; rate uses nightly `total_amount` + configured `ri_policy.rate_floor_amount/rate_floor_tolerance`. No new thresholds invented; unset pending. **Real-schema positive+negative tested.** Full C-05 approved-override and complete production-source acceptance remain pending.

## WhatsApp server boundary

`ri_queue_whatsapp` requires active lodge member, owner/admin/manager, explicit destination consent, owner-case lodge scope, stable key + conflicting-payload rejection; durable `ri_whatsapp_outbox` + append-only `ri_whatsapp_delivery_event`; `ri_record_whatsapp_delivery` service-role only; no SMS; status `not_configured`; no provider activation. Edge `ri-whatsapp-send` currently returns `success=false,status=not_configured,sent=false`, no network. Test doubles use `ri_record_whatsapp_delivery`. **Persist owner cases independently; WhatsApp cannot clear cases.** Provider/template activation deferred.

## Phase status and pending configuration

- Phase 0 records `ri_policy` but `phase0_signed_off_at/by` is not set; no product sign-off or runtime verification claimed. Existing rate policies/tolerances retained; new floor/tolerance, random frequency, grace, C-09/C-26 thresholds pending. No new thresholds.
- Phase 1 preserves existing authorized housekeeping; reception narrowing to report-only + replacement workflow + tenant notice pending.
- Phase 2 C-01/C-02 + C-24 + C-27 additive; independent staffing, scheduler, qualified `lock_log_import`, historical cutoff reconstruction pending. C-24 eligible-stay + emergency enforcement added in migration 13; outage paper-register reconciliation + late-evidence review/scheduler remain pending; no claim of complete C-24 operational rollout.
- Phase 3a C-18 proven on disposable for booking refund + customer-credit transfer; migration 11 adds adjacent protections, full prepayment-schema acceptance pending; group refunds pending. Phase 3b offline `ri_offline_intent` durable holds + original keys; **client adoption + replay rechecks pending**; existing offline eligibility not removed.
- Phase 4 v2 runtime on disposable; migration 14 populates `backdated_posting`, `offline_replay_after_close`, `deposit_unreconciled`, `rate_below_floor` with real-schema positive/negative coverage; no new thresholds invented. `manual_room_status` separate C-20 migration 12; complete C-04/C-05/C-07/C-08 source/threshold acceptance + C-08 queue continuity proof pending. `control_not_performed` is one row combining control-health failures + missing independent coverage, real-schema missing-count tested; full C-13 integration review pending.
- Phase 5 no SMS/provider; C-25 minimal implementation + pending UI; C-11 no renumbering; public unguessable-reference issuance/verification review pending.
- Phase 6 scheduler + app UI pending; no silence-as-healthy.
- Phase 7 **disabled** for accounts-office manual mode: no reception cash-up, provider, automated bank/deposit reconciliation; C-09/C-26 other integrations disabled. Bar and Legacy POS unaffected. Offline paper/manual evidence in scope. No provider/bank claims.
- C-17/C-23 session/PIN-derived actor is enforced on new contracts; complete cross-surface sweep pending. Existing callers requiring a separate verify then approve must be updated/tested; no claim installed queued **refund** replay without fresh server verification. **Installed charge-void compatibility is preserved.**

## Test evidence

- **Full ordered local replay PG17.6 + hypopg:** `tests/run-revenue-integrity-full-ordered-postgres.ps1 -HypopgRoot <temporary hypopg root>`; fresh non-reset cluster; **546 ordered local migration files PASS**; `hypopg=hypopg`; temporary extension files cleaned; **no production target**. Local replay excludes remote-only history, which remains separately flagged. Read-only hosted check on verified disposable `repsrmlomedqrmrdsbga`: `20261112120000 invoice_summary_exclusive_event_parity`; hosted PG17.11 not PG17.6; existing 524-row history not fresh.
- **C-24 transactional real-schema verified disposable PG17.6:** `tests/revenue-integrity/c24-real-schema-assertions.sql`; emergency + durable original evidence + owner case + exact replay + changed-payload denial; rolled back. `tests/run-revenue-integrity-disposable-postgres.ps1` also passes nonblank key, no-stay denial, append-only UPDATE/DELETE/TRUNCATE and changed replay. **Concurrent race exercised in `tests/run-revenue-integrity-disposable-postgres.ps1`: two simultaneous independent psql sessions, same original key/payload -> one event, one create + one replay; disposable cluster cleanup. Full ordered replay PASS.**
- **C-20 transactional verified disposable PG17.6:** `[{"result":"PASS C-20 assertions; transaction rolled back"}]`; occupancy conflict, event/audit/reconciliation/owner case, retry; post-run `room=0,user=0,table_present=0`; no remote persistence. Regression `tests/revenue-integrity/c20-manual-room-status.sql`. Full ordered replay PASS.


- `pwsh -NoProfile -File tests/run-revenue-integrity-disposable-postgres.ps1`: **PASS**, bundled PostgreSQL 17.6; cleanup. Includes prior Phase −1/POS/C-24 + hardened reset transport/audit checks.
- `pwsh -NoProfile -File tests/run-revenue-integrity-real-schema-postgres.ps1`: **PASS**, fresh real baseline schema + ordered relevant migrations + C-18/C-19/C-24 + phase migration; C-18 both arities/replay/forged/self denial; C-19 full `full_demo_reset`, original audit unchanged, append-only, unauthorized denial; phases 0–7 runtime; cleanup. **Focused disposable, not full hosted acceptance.**
- `npm run test:pos-financial-truth`: **7/7**. `npm run test:queue-replay-authority`: **9/9**. `npm run test:financial-reconciliation-authority`: **5/5**. `npm run test:financial-integrity`: PASS. `npm run test:offline-queue-critical`: PASS. `npm run test:luna-sql-source-contracts`: **33/33**. `npm run test:luna-disposable-db-gate`: earlier baseline evidence, not rerun for final edits.
- `npm run build`: PASS. `npm run build:hospitality-pos` (Bar): PASS. `npm run legacy-pos:build` (Legacy POS): PASS. Build warnings retained, not suppressed. `npm run test:pos-financial-truth` checks shared behavior; no Bar local-migration change; no Legacy POS change.
- Queue test emits existing nonfatal Electron test-double IPC warnings; **0 failures**. No provider test against live provider. Concurrency/two-lodge/PWA/queued-installed full-matrix on complete hosted schema, Bar shared-RPC against full Bar schema, and Legacy POS against full Legacy schema not run in final disposable pass; retain as release gates.
- **Bar manual impact:** no customer-facing Bar workflow/manual change in this disposable revenue-integrity migration set; no Bar PDF/screenshot update claimed. Legacy POS intact. Reassess if applied to a Bar lodge.

## Migration-history discrepancy

Remote-only **`20261112120000` `invoice_summary_exclusive_event_parity`** was previously verified read-only on hosted disposable infrastructure; it is not in this working tree. Local has `20261112100000`, `20261112110000`, `20261112130000`, not `20261112120000`. **Unresolved; release blocked.** Do not repair/pull/reset. Independently reconcile authoritative history. Read-only recheck on verified disposable `repsrmlomedqrmrdsbga` returned `20261112120000 invoice_summary_exclusive_event_parity` remotely and no matching local file; no mutation occurred.

## Rollout order

1. Independent Codex review of every exact file + digest + changed contract + pending flags; separate explicit release authorisation. Verify no production target. Capture backup/PITR, schema dump, migration history, roles/grants, capability overrides, existing rate policies/tolerances, queued v1/replay inventory, Bar + Legacy POS compatibility matrix, C-24 existing register, C-25/WhatsApp consent state, and emergency/outage procedures.
2. Full ordered replay PASS on fresh non-reset PG17.6 + `hypopg`; `tests/run-revenue-integrity-full-ordered-postgres.ps1`. Reapply remote-only discrepancy only after independent history review on disposable; run source + focused + full schema + concurrency/two-lodge + PWA + installed/queued tests; verify no v1 receipt mutation; run `pg_get_functiondef`, grants, RLS, append-only, original-key conflict and rollback checks.
3. Short installed-client cutover review. Keep both refund arities. Hold unverified/offline intents original keys. Update any caller currently treating `record_booking_refund` as exposed. Update approval caller to retain independent PIN + fresh challenge + original operation key. Do not auto-resend ambiguous operations. Keep C-09/C-26 disabled. Keep provider unconfigured.
4. Apply migration **1...14 in numeric order**, each transactional; record operator/time/digest; verify no drift. **No application command is provided.** Phase activation separate; production release authorisation separate. Deploy edge only after DB review + no provider; remain `not_configured`. Schedule C-01/C-13/C-14 only after staffing/timezone/threshold review.
5. Smoke read-only first; synthetic nonfinancial only on disposable. On any auth/audit/ledger mismatch pause; do not proceed.

## Forward recovery (no destructive rollback)

- Failed transaction: inspect output; transaction rollback expected; verify no partial objects/effects; fix forward with **new numbered migration** after current history; never edit applied SQL.
- Ambiguous post-commit/RPC timeout: query original key + payload + authoritative result first; retry only same original key/payload; never re-key; hold unknown intent. Never reverse financial effects manually.
- Partial apply: inspect actual catalog; add forward corrective migration. No `migration repair`, `db pull`, history rewrite, reset, delete audit. `financial_audit_log`, `refund_approval_requests`, `ri_owner_case_event`, `ri_whatsapp_delivery_event`, `ri_night_audit_close_snapshot`, original operational evidence preserved.
- C-19 reset is test-only; original audit cannot be updated/deleted/truncated. Recovery uses append-only corrective events, not audit restoration by deletion.
- C-12 unknown/ambiguous delivery remains durable; no automatic resend; provider remains disabled. Reconcile provider evidence before any future provider adapter.
- Disable phase/provider flags and new callers if incident; pause replay; keep old v1 readers; forward-fix + replay held originals only after authority/server verification. Preserve offline queues. C-24 manual register + paper outage register recover original event time/reference; no lock-hardware requirement.
- Append owner case event/resolution; independent reviewer; original evidence not rewritten. Forward-fix reconciliation version + historic verification rather than mutate old receipts.

## Edge functions and docs

- `supabase/functions/ri-whatsapp-send/index.ts` server boundary, `not_configured`, no network/secrets.
- `docs/REVENUE_INTEGRITY_PHASE0_7.md`, `docs/REVENUE_INTEGRITY_AND_INTERNAL_CONTROLS_PLAN.md`.
- `PROJECT_STATE.md` current status.
- `tests/run-revenue-integrity-real-schema-postgres.ps1`, `tests/revenue-integrity/{c18-real-schema-assertions.sql,c19-real-schema-assertions.sql,ri-phases-real-schema-assertions.sql}`.

## Audit addendum 2026-12-08

Re-verified on fresh disposable PostgreSQL 17.6 + `hypopg` (no production, no hosted mutation):

- `tests/run-revenue-integrity-full-ordered-postgres.ps1`: `FULL ORDERED REPLAY PASS: 549 migrations applied; hypopg=hypopg` (count corrected from the earlier 547; the working tree gained migrations since), then `PASS: full-schema prepayment independent PIN + prepayments.refund/reverse + exact replay + balances + entitlement`, `ROLLBACK`.
- `tests/run-revenue-integrity-disposable-postgres.ps1`: `ALL PHASE -1 ASSERTIONS PASSED`; `PASS: C-24 concurrent identical retry -> one event, one create + one replay`.
- `tests/run-revenue-integrity-real-schema-postgres.ps1`: `PASS C-18`, `PASS C-19`, `PASS C-24`, `PASS Phase 4`, `PASS additive phases 0-7`.
- `npm run test:luna-sql-source-contracts`: 33/33.
- `docs/REVENUE_INTEGRITY_ORDERED_MIGRATIONS.sha256`: 14 ordered RI migrations, 0 digest mismatches.

Full-prepayment test fixes (test-only, no migration changed): the challenge payload must use the same numeric scale the RPC rebuilds (`round(p_amount,2)` => `25.00`) because the approval binds `md5(payload::text)`; and the ledger `refund duplicated` count must run after `reset role` because RLS hides `customer_credit_ledger` from `service_role` (verified 0 visible as `service_role`, 1 row after reset; no duplicate row was ever created).

Still open, not claimed done: C-01..C-27 full coverage; combined two-lodge/installed-client/queued-offline/Bar+Legacy full-schema acceptance; artifact digest regeneration after no further edits; consolidated final handoff; independent review and explicit release authorization. Nothing applied to production.

### Remote-only migration report (read-only)

After the disposable credential was corrected, the marker was verified (`repsrmlomedqrmrdsbga`, `postgres`, `LUNA-REMEDIATION-DISPOSABLE-v1`, `allow_mutation=true`) and history was read inside a read-only transaction. No repair, pull, push, reset or history change was performed.

- Remote history: 524 rows, max version `20261112130000`. Local tree: 549 migration files. Remote-only versions: exactly 1.
- Remote-only: `20261112120000 invoice_summary_exclusive_event_parity` (local file absent; local neighbours `20261112100000`, `20261112110000`, `20261112130000` exist).
- Recorded statements patch `public.get_invoice_summary(uuid,uuid)`: a zero parent-event total is not a reconciliation error when the event has an exclusive booking (`reservation_scope = 'exclusive_lodge' and exclusive_booking_id is not null`); overlapping receipts are still flagged. For review by the release owner; not reconciled by mutation.

## Consolidated handoff (final, 2026-12-08)

Exact ordered set and digests: `docs/REVENUE_INTEGRITY_ORDERED_MIGRATIONS.sha256` (14 RI drafts). Supporting artifacts: `docs/REVENUE_INTEGRITY_ARTIFACTS.sha256`.

Changed contracts (all retain their public signatures): `app_user_has_capability`/`app_require_capability` (mode-aware), `refund_customer_credit` (independent approval, service/internal original revoked), `reverse_customer_credit_entry` (same), `void_duplicate_event_payment` (same; original `success=false` output retained), `update_booking_payment`, `record_booking_refund`, `approve_booking_refund` (9- and 10-arg), `reset_test_data` (separate reset event, original audit preserved), `record_lodge_key_event` (append-only register), `update_room` (reason + stable key + actor + PWA guard), `ri_run_reconciliation_v2` (v2 events beside unchanged v1), plus additive `ri_*` phases 0-7 tables/RPCs and `_ri_consume_independent_approval`.

Verified results (fresh disposable PostgreSQL 17.6 + `hypopg`): full ordered replay 549/549 PASS; full-prepayment PASS; Phase -1 disposable PASS incl. C-24 concurrency; real-schema C-18/C-19/C-20/C-24/Phase 4/phases 0-7 PASS; SQL source contracts 33/33; offline/queue/reconciliation/POS-truth suites PASS; `legacy-pos:test` 219/0; desktop, hospitality-pos and legacy-pos builds PASS.

Rollout order: apply the 14 ordered drafts in filename order after independent review; forward-only, one transaction per file, verify each object before the next. Recovery: see the recovery section above; never rewrite applied history, never delete audit, replay only original keys.

Not complete: C-01..C-27 are not each proven by a dedicated runnable acceptance here; combined two-lodge/installed-client/queued-offline/Bar+Legacy full-schema acceptance is not one green run; remote-only `20261112120000` is reported, not reconciled; the hosted project is not a fresh PG17.6 replay target. Independent review and explicit release authorization are required before any deployment. Nothing applied to production.

