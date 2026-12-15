# First-customer audit implementation tracker — 2026-12-10

Implements `BAR_FIRST_CUSTOMER_AUDIT_AND_FIX_PLAN_2026-12-10.md` (source-only pass).
No signing, disposable/live customer tests beyond the isolated local test cluster,
customer-service changes, hosted activation, commits or pushes were performed.
The staging area and unrelated working-tree changes were preserved; nothing was staged.

Verdicts: **PASS** = implemented and verified by a named test/build below.
**PARTIAL** = source implemented, runtime/per-PC verification still open.
**UNVERIFIED** = not exercised (needs separately authorized install/live evidence).
**DEFERRED** = P2 lane tracked separately per plan §2/§7.

## P0-A — single writer / forced promotion

| Item | Verdict | Evidence |
|---|---|---|
| Gate production force-promote on verified persisted fence proof | PASS (source) | `services/bar-local/src/operations/replication.ts`: `forcePromote` now requires a trusted-bootstrap `verifyVerifiedPromotionFence` plus proof bound to old host/storage, system identifier, business, authority, previous/next epoch, final WAL and case ID; refuses before `pg_promote`. Packaged entrypoint supplies neither dep nor proof, and `admin.ts` passes `fenceProof: null` (never from request body), so the route fails closed. Unit tests `services/bar-local/tests/replication-force-promote-gate.test.mjs` (5/5). |
| Advanced UI shows unavailable state, no false “every copy is fenced” claim | PASS (source) | `BarRecoveryPanel.tsx` Advanced section disabled with reason; superseded-PC banner corrected. |
| Standby `Current` badge requires exact enrolled replica in a fresh report | PASS (source) | Stored enrolment `application_name` + scope + timestamp; revalidated on refresh; lagging/absent replica loses badge. Aggregate counts no longer restore it. |
| Two-host acceptance (planned/unplanned loss, stale copy returning, …) | UNVERIFIED | Needs two PCs and separately authorized live qualification. Recovery path remains unqualified for takeover. |
| Till rejoin/reconcile after promotion | PARTIAL | Epoch bump already fences reachable copies at DB level; explicit re-enroll/retire UX unchanged and unqualified. |

## P0-B — My Cash-up

| Item | Verdict | Evidence |
|---|---|---|
| Branch on committed authority; fail closed locally, never hosted fallthrough | PASS | `HposMyCashup.jsx` local branch throws scoped error when local adapter absent; same guard pattern applied in `HposMyShift.jsx` (refresh, outlet change, start shift, self-PIN, feedback). |
| One atomic close+submit (no `shift.close` then `cashup.submit` with fresh UUIDs) | PASS | Local submit now uses existing `cashup.handover` via `createLocalHposMyCashupApi.submit` with exact `expected_shift_version`, decimal-string count, and an operation ID persisted in localStorage **before** dispatch (reused on retry/recover; changed amount under a saved ID is refused). No SQL change needed — contracts already existed (0094). |
| Returned-count correction path | PASS | `listReturned()` + “Open returned count” opens the rejected shift by ID and resubmits through the same atomic command (SQL updates rejected cashup in place). |
| Rendered verification | PASS | `native-hpos-my-cashup-rendered-smoke.test.mjs` passes with system Chrome (one `cashup.handover`, exact payload, returned correction). |
| Shared-drawer / delegated / attendance models | PARTIAL | Shared-drawer deflection unchanged; delegated handover adapter untouched. Physical cash models unexercised on a till. |

## P0-C — product, sale, close flows

| Item | Verdict | Evidence |
|---|---|---|
| Comp command registered end-to-end | PASS | Desktop `ALLOWED_COMMANDS` now includes `sale.comp` (legacy already did); registry, service mapping and approval capability already existed. Parity test asserts both clients exactly equal the registry. `0199` contra-revenue remains `.pending` and excluded — COGS posting active, Sales-Discounts contra-revenue **not** posted (withheld feature, tracked). |
| `reports.slow_movers` registered | PASS | Added to bar-contracts registry (filters `outlet_id`, `days`) and both client allowlists; SQL 0204 already shipped. |
| Structured product-save boundary outcome | PASS (source) | `nativeHposMenu.js` wizard wrappers return `{outcome:'refused', code, field}` for definite pre-dispatch `VALIDATION_FAILED`/`OPERATION_NOT_FOUND`; genuine unknowns still throw. Wizard branches on structured fields; message parsing retained only as legacy fallback. Runtime first-product acceptance UNVERIFIED (no install). |
| Finance period-close reachable only via real contract | PASS | `BarLocalFinanceWorkspace` no longer calls unregistered `accounting.period.close`; it now calls `accounting.period_close.prepare`. Legacy client bogus `accounting.period.close` entry replaced with the three real `period_close.*` commands. |
| Period-close parity function + checklist query + allowlist repair | PASS | New migration `0209`: implements `cmd_period_close_parity` (prepare stores version+checklist; close requires exact version+hash+ready+independent approval; reopen requires version+approval+reason), `accounting.period_close.checklist` query, inserts missing `cmd_manual_journal_action`/`cmd_period_close_parity` allowlist rows and retires `cmd_period_close`. DB test `api-period-close-parity.test.mjs` passes on isolated cluster. |
| Cash & Close report identity (report ID/scope/revision/watermark/hash/approval) | PARTIAL | Existing `hposCashupApi` validation retained and its adapter tests pass (19/19 focused set); full report-export/settlement audit not re-exercised this pass. |
| Promotions/modifiers per-PC application check | UNVERIFIED | Source repair pre-existing; needs per-PC authenticated verification. |

## P0 — qualified build

| Item | Verdict | Evidence |
|---|---|---|
| Staged payload completeness gate | PASS | `stage-bar-local-server.mjs --verify-only` now also compares `source_fingerprint` and the exact expected-vs-staged migration set/digests. It correctly **failed** the stale pre-fix stage, then passed after re-staging. |
| Re-staged payload includes 0205–0209 | PASS | `build/bar-local-server` re-staged: 2,200 files, 196 migrations incl. 0205–0209; `--verify-only` passes. |
| Lockfile bar-contracts workspace record | PASS (surgical) | Isolated regeneration proved the entries; wholesale lock replacement churned 196 unrelated entries, so only the two missing `bar-contracts` entries were added to `package-lock.json` (JSON-valid, `npm ls` OK). Full clean-cache `npm ci` proof remains UNVERIFIED. |
| Root `bar-local:build` script for isolated runner | PASS | Added; isolated DB runner now completes its build step. |
| Builds | PASS | `npm run build:hospitality-pos`, `npm --prefix legacy-pos run build`, `npm --prefix services/bar-local run build` all pass. |
| Per-PC backup/restore/migration qualification, authenticated confirmations | UNVERIFIED | Needs separately authorized install on customer-class PCs. Do not transfer Taung evidence. |
| Bar test suite reconciliation (77 reported failures) | PARTIAL | Focused sets now pass: parity core 5/5, cashup/my-shift/drawer/build-input 19/19, PIN-duplicate + period-close + self-PIN isolated DB tests pass. Full `test:bar` suite was not re-run; remaining failures untriaged. |

## P1 — screens, PIN protocol, licence, recovery page

| Surface | Verdict | Notes |
|---|---|---|
| Floor workspace | PASS | `RestaurantTables` now branches to local floor API (`pos.tables`, `table.save` with `expected_version`, archive) in Local Bar, fail-closed when adapter absent; hosted path unchanged for Restaurant. |
| Kitchen analytics alias | PASS | Parked as restaurant-only unavailable in Bar shell. Kitchen workspace/stations already local-branched (verified pattern, untouched). |
| Sell card bridge | PARTIAL | Bridge no longer hard-disabled locally; readiness fed from `device.till_profile` via new scoped `getPaymentTerminalSettings`; provider request ID persisted per tender (2h window, cleared on payment close). Manual entry remains. Physical bridge UNVERIFIED. |
| My Shift / self PIN fallbacks | PASS | Local-authority guards added (see P0-B); handover-effect TDZ bug fixed by hoisting `active/openDate/today`. |
| System Health | PARTIAL | Local queue now = unsettled local intents (retry exact IDs; clear/discard-void disabled locally); local audit via `audit.search`; scanner barcode lookup via local menu, verification persisted to per-device preferences (new migration 0208 + contract/adapter allowlists); support reports saved on-Bar via `support.report.create` (honest not-sent copy); mesh section/subscriptions hidden locally; morning check no longer depends on hosted sync. Outbox/export counts not surfaced in this pass. |
| Subscription & licence states | PASS (source) | Settings reads `service_license_status` independently and renders trial-active (days remaining, add-ons included), perpetual, dated-active, licence-expired and trial-expired states distinctly; failed post-refresh no longer overwritten with success. `adminRefreshEntitlement` is now owner maintenance (`requireTradingReady=false`, service fences unchanged) so empty/locked Bars can repair licence. |
| Staff PIN duplicate prevention | PASS | `staff.create`/`staff.update`/`staff.pin.change_own` execute transactionally under a business advisory lock; duplicate check (session-bound verifier read, new `service_staff_pin_verifiers` in 0209) runs in the same transaction excluding the resulting staff row, so exact journal replay still succeeds. DB test incl. concurrent-create race passes. Commissioning owner path exempt (single owner). Pre-existing duplicates in live DBs are **not** auto-remediated — owner reconciliation still required. |
| Approver dialog/generic response, 0207 self-approval scope | PARTIAL | Existing generic ambiguous-approval behaviour and 0207 narrow staff.manage exception were already in source and now ship in the staged payload (0205–0207 included). Per-route edge verification UNVERIFIED. |
| Recovery page usability | PARTIAL | Added “Protection at a glance” cards (local backup / second copy / optional cloud) each with latest verified point, current problem and one next action; usual sequence guidance. Collector completeness, escrow custody evidence and hosted deployment remain UNVERIFIED/deferred. |
| Welcome/setup, Control/Customers/add-ons, header/search, exports (Excel/PDF), print/scanner/drawer hardware | UNVERIFIED | Not exercised this pass; no installs or live devices authorized. Feature exposure for unported cloud branches remains gated by existing addon gates. |

## P2 — tracked separately (dark lanes)

| Lane | Verdict | Notes |
|---|---|---|
| Command Central row-product actions | PASS (source) / DEFERRED (deployment) | `Releases.jsx` row actions now use the row’s product (apply, rollout save, status, history, confirmation operation ID and label); product switch resets stale results. Deployed-schema reconciliation and any additive migration remain deferred — no hosted change made. |
| Cloud revenue-integrity canonicalization | DEFERRED | No code change. Fixture correction retained from handoff; action-specific money canonicalization and remote-only migration `20261112120000` reconciliation remain open items here. |

## Second pass (Q2) — 2026-12-10 follow-up

| ID | Verdict | Evidence |
|---|---|---|
| Q2-01 entitlement gate (trial/paid both refused) | PASS (source) | `readLocalEntitlementState` now projects effective entitlement only from a fresh in-session licence read cross-checked against the bootstrap authority identity/features; trial → all add-on keys, active licence → its features, expired/absent/unverified stay locked with distinct copy. localStorage licence cache removed from authorization path; licence re-read on login/scope change, 60s poll, window focus, and gate refresh (`refreshEntitlement` re-reads licence + bootstrap). Capability remains separate (`accounting.*` checks unchanged in screens). Synthetic-snapshot execution not re-run; gate logic unit-inspectable in `LocalBarHposShell.jsx`. |
| Q2-02 Charts/AP hosted paths | PASS (source) | Shared `useLocalAccountingScope` (verified bootstrap) in `RestaurantAccountingUi.jsx`; Chart of Accounts and AP now branch to scoped local adapters before any effect/action (hosted IPC unreachable in Local Bar); Balance Sheet wired to local statements + period-close adapter; BankRec/Budgets/Tax fail closed locally with explicit unavailable copy (zero hosted calls); hosted accounting-activation route parked unavailable in Bar shell. Rendered smokes for Chart, AP, GL and Payroll pass with Chrome (fixtures brought to authenticated scopes). |
| Q2-03 card terminal approval semantics | PASS (source) | Both POS hardware adapters: explicit decline/pending/cancel/reversal wins over transport success; approval requires provider evidence from the answer (approval code or transaction reference — never the outgoing reference) with amount/currency match; otherwise `unresolved` (never paid). Timeout/network also `unresolved`. HposTerminal intent is bound pre-send to scope/tender/amount/currency, persists without expiry or mount-clear, blocks different-amount retries while unresolved, and offers recheck-same-request / manager-confirmed-no-charge reconciliation. Manual entries labelled operator-confirmed. Adapter regression cases added (`tests/pos-hardware-adapter.test.mjs` passes). Physical terminal UNVERIFIED. |
| Q2-04 fractional tax/threshold | PASS (source) | Settings tax field is now **Default tax rate (%)** (“Enter 14 for 14%”) with string-only conversion (14→`0.14`, 14.5→`0.145`, 0→`0`); threshold preserved as exact decimal string (10.25 stays `10.25`). Old numeric pending intents are repaired to exact strings only when no journal entry exists (operation ID unchanged). Read-back shows saved percentage. |
| Q2-05 business-wide period close | PASS (source) | 0209 assessment is business-wide (all outlets’ drafts/journals), snapshot hash covers ordered journal evidence (ids/dates/memos) + checks/blockers, unconditional “reviewed” check replaced with computed evidence snapshot. Two-outlet blocker proven in DB test (other outlet’s submitted draft blocks prepare; removing it allows ready close). 0199 remains `.pending` and is not exposed as complete. |
| Q2-06 forced promotion | PARTIAL (unchanged) | Fail-closed gate verified again; production takeover still unavailable pending a qualified fencing provider and two-PC drills. |
| Licence-lock banner backup | PASS (source) | Banner now requires the bridge, sends a confirmed `CREATE_RECOVERY_BASE` request with stable ID + reason, and only claims success on a matching job result (`id`/`kind`/`state`), directing the operator to verify in Local Recovery. |
| Source-pattern test failures (Till/Open Tabs/entitlement) | PASS | Open Tabs expectations updated only after verifying equivalent current behavior in `pos.js`/`HposLayout.jsx`; till-selling and entitlement-wiring suites pass. |
| Rendered GL/Payroll fixtures | PASS | Fixtures brought to fully authenticated scopes (bootstrap/role/device); GL and Payroll rendered smokes pass with Chrome; Manual Journal submit flow exercised through GL screen presence + existing adapter tests. |

## Second-pass verification follow-up (Command Central delivery, Taung grant read, payment round 2, staff sign-in)

| Item | Verdict | Evidence |
|---|---|---|
| Taung grant read permission | PASS (source) | `readEntitlementState` now reads via allowlisted `service_authority()` (runtime role has no SELECT on authority); absent/malformed authority is an error, never version 0. Settings shows ONE section-specific grant error with retry (no duplicate banner+card); licence and grant states render independently; trial+version-0 reads “Trial active. No paid licence installed yet.”; trial toggles bind to verified owned add-ons, owner-only editing, and refresh routes immediately via a preference-changed event the shell listens to. |
| Command Central grant delivery (receiver) | PASS (source, undeployed) | `syncEntitlementGrant` now resolves one product-scoped commercial decision via `get_lodge_entitlement`: bundles granted only when every catalog included-feature is effective, with prerequisite closure (Accounting requires Stock); base-only paid licences sign an empty-feature grant instead of 404; expiry is the decision’s policy-bounded `offline_valid_until` (no fixed 14-day invention); `signAndPublishGrant` returns the complete signed document the local verifier requires. Local verifier now accepts empty feature lists; migration **0210** splits trading eligibility from add-on cardinality and makes `assert_feature` expiry-first on the monotonic clock. No deployment performed. |
| Q2-03 payment safety round 2 | PASS (source) | Generic transport success is no longer an approval claim; amount/currency echo is mandatory and request-id echo is bound when present; intent persists-or-aborts before dispatch, is kept through sale commit (cleared only on committed-sale reset), and an already-approved intent short-circuits re-sends. Unresolved attempts block card/split payment submission. Manager reconcile requires a different manager’s PIN approval (approval record bound to the request/fingerprint) — no direct clear. Explicit manual-vs-automatic radio choice on Sell and split tender; manual evidence labelled operator-confirmed. Adapter regression cases pass. Physical terminal UNVERIFIED. |
| Q2-04 intent repair hardening | PASS (source) | Numeric-intent repair now requires a positive scoped check (open-intents list readable AND authoritative operation status known/absent) before transforming; any ambiguity preserves the intent unchanged. |
| Q2-05 close locking/evidence | PASS (source) | Migration **0210**: manual-journal writes take the same period-row lock as close (seed + FOR UPDATE wrapper); assessment digest now covers canonical journal-line evidence (account/debit/credit per entry). 0210 is additive for already-installed versions; 0208/0209 untouched in chain history. |
| Staff sign-in at front door | PASS (source+DB) | Login offers **Staff sign-in** (name + PIN) beside owner form when a Bar is selected; service resolves exactly one active staff by exact name in the device’s business (`service_staff_id_by_name`, 0211), then runs the identical PIN/lockout/session flow. No staff list exposed pre-login. DB test passes. |
| Cashier till handoff roster | PASS (source+DB) | New session-bound `GET /v1/roster` (pos.view) returns minimal active roster; till picker uses it in Local Bar (staff.list fallback for older services); shared-terminal mode now enables for pos.view sessions, not only pos.manage. Overlay activation still verifies the incoming operator’s own PIN. |
| Self cash-up for default cashiers | PASS (DB) | Migration **0211**: `cashup.mine` and `cmd_cashup_handover` now require pos.view + server-side own-shift ownership (already enforced in-body); review/reopen/delegated keep pos.cashup. DB test: cashier signs in by name, opens shift, reads own cashup.mine, hands over own count — all without pos.cashup. |
| Cash models in Sell/My Shift | PARTIAL | Shared drawer: Sell no longer offers generic personal Start shift (Unlock Till until verified, then resume/start own till shift under the open period with no float prompt; period closed → “Open shared drawer” pointer, basket preserved); My Shift hides the float form for shared outlets and points to Staff shift close. Personal-bank explicit float unchanged. Both-models two-bartender runtime exercise UNVERIFIED. |
| Full screen | PASS (source) | Small top-right icon button only on Sell header and customer/bar display headers (plus F11 scoped to those routes); no shell-wide button. Display launches in Local Bar route through `barLocal:openDisplay`. Window behaviour UNVERIFIED (no install). |
| Recovery UI simplification | PARTIAL | Single Local Recovery heading (panel duplicate removed; trading-readiness card removed from System Health recovery overview), reason field moved above the actions it gates, four distinct protection cards (Backup on this PC / Copy on another drive / Standby PC / Cloud backup) each with verified time + one action (incl. Test-this-backup scroll to the drill), and two incident-flow cards (standby-survived guidance / replacement-PC restore via Welcome). Real-fixture walkthrough UNVERIFIED. |
| Q2-06 forced promotion | BLOCKED BY DESIGN (unchanged) | Still fail-closed pending qualified fencing provider + two-PC drills. |

## Review-of-follow-up round (card tender, first drawer, commercial projection)

| Item | Verdict | Evidence |
|---|---|---|
| Card tender contract | PASS (source) | Dedicated `terminal.reconcile_no_charge` command (registry + SQL 0212 + both clients): manager PIN approval consumed server-side, audit row bound to request id + fingerprint. Adapters require explicit approval + provider evidence + amount/currency echo + request binding (missing echo = unresolved). Sell keeps the approved intent through sale commit (cleared only on committed-sale reset), blocks card/split completion while unresolved inside `completeOrder`, binds fingerprint to business/outlet/device/operator/tab/cart tender, short-circuits already-approved tenders, and persists-or-aborts before dispatch. Physical terminal + restart/relay-loss drills UNVERIFIED. |
| First shared drawer | PASS (source) | Staff shift close now shows the drawer card for a verified shared outlet even with no Till-shift candidate (first opener counts float + opens period there); Sell routes shared holds/Pay to resume-or-open without a personal float; personal float dialog names the authenticated operator and refuses unverified attribution. Two-bartender runtime exercise UNVERIFIED. |
| Commercial assignment → add-on projection | PASS (source, undeployed) | Receiver resolves bundles from `get_lodge_entitlement` effective features **union** assigned enabled `lodge_features` rows (the POS projection gap), with prerequisite closure, fail-closed incomplete-catalogue handling, and dated-lease fail-closed (perpetual only from explicit terms). Shell treats base-only paid as verified-with-zero-add-ons; 0212 unifies licence reason (expired grant + live trial reads trial_active) across UI and server. Hosted deployment + assignment/renewal/downgrade exercises UNVERIFIED. |
| Trial GL posting predicate | PASS (source) | Migration 0212 `assert_feature` is expiry-first on the monotonic clock; UI, shell projection and SQL now make one trial/paid decision. Sales/returns/close GL reconciliation under trial UNVERIFIED. |
| Full screen scoping | PASS (source) | Icons only on Sell header and customer/bar display headers (top-right, inline, non-obscuring); F11 scoped to those routes; display launches in Local Bar use `barLocal:openDisplay`; icon state comes from the main-owned window toggle result. Window/monitor behaviour UNVERIFIED. |
| Recovery UI truthfulness | PARTIAL | Single heading, four cards, incident options and reason placement implemented; copy card now distinguishes folder-copy from physical separation in copy. Real-fixture walkthrough and both recovery acceptance scenarios remain UNVERIFIED. |
| Staff sign-in acceptance | PARTIAL | API/SQL proven (name sign-in, roster, self-cashup DB test). No pre-login roster, suspended/wrong-outlet refusals are service-enforced in the existing session flow; paired-device two-bartender UI exercise UNVERIFIED. |
| Manifest count correction | NOTE | Staged payload now: 2,216 files, 209 migration entries (208 `.sql` + `0199` `.pending`); earlier counts predated local migrations 0213–0222. |

## Round-4 review follow-up (card guard persistence, commercial decision, licence unification)

| Item | Verdict | Evidence |
|---|---|---|
| Card tender payment boundary | PASS (source) | Persisted intent is re-read at mount and fresh at `completeOrder` (not React state): unresolved (`sent`) blocks card/split completion, automatic mode requires a matching approved fingerprint (business/outlet/device/effective-operator/tab/cart-key/tender/amount/currency) before Pay, and the intent clears only when the committed sale’s captured fingerprint matches. Approval actor now follows till dispatch (`#requireTillAuth` in both approval paths). Adapters require request-id echo. Physical terminal/restart drills UNVERIFIED. |
| Commercial decision projection | PASS (source, undeployed) | Hosted projection corrected in new migration **20261210120000_bar_pos_entitlement_projection**: `get_lodge_entitlement` now merges enabled lodge_features for hospitality-pos (assigned add-on snapshot) with package features and explicit overrides applied last — one authoritative decision. Receiver unions nothing extra beyond checking the decision; incomplete catalogue/lease reads fail closed; perpetual only from explicit terms. |
| Base-only / trial accounting consistency | PASS (source) | Shell treats base-only paid as verified with zero premium features; 0212 licence reason + local migration **0213** expiry-first monotonic `assert_feature` and trial-aware `source_posting_enabled` (0033 predicate) make UI, trading lock, commands and GL posting use one effective decision. DB tests pass on the 199-`.sql` chain (200 staged entries incl. the `.pending` file; bootstrap + staff/period-close/PIN/self-PIN tests re-run 2026-12-10 after 0213). |
| Full-screen scoping | PASS (source) | Icons only on Sell header and customer/bar display headers (gated to local Bar authority), F11 scoped to Sell/customer/bar routes, window state read back on mount via state-only toggle. |
| Recovery copy/setup guidance | PARTIAL | Copy card now names the configured destination and states folder≠physical-drive proof; cloud card has Set up cloud backup scrolling to the section with a 4-step next-action summary (blocker shown before credentials when unconfigured). Real-fixture walkthrough UNVERIFIED. |

## Round-five review follow-up (Recovery overhaul, card journal, licence pinning)

| Item | Verdict | Evidence |
|---|---|---|
| Local Recovery overhaul | PASS (source + rendered fixture) | Single parent header (Bar name + Refresh status, support details collapsed); duplicate summary blocks removed; four protection cards each with one status, latest verified time where available, and one state-appropriate action (Back up now / Choose folder or Copy / Refresh standby / stage-derived cloud action); cloud region replaced by an inline focused stage (checking / read-failed—Retry / setup-required / create-or-sign-in / verify-email-only-when-pending / link / first-backup / protected) with raw scheduler reason, missing primitives and receiver fields moved to collapsed "Details for support"; Recover this Bar heading with the two incident choices; routine backup/copy actions sit on their cards, till-journal/recovery-operations exports moved into Recovery encryption keys details. New rendered smoke `recovery-overhaul-rendered-smoke.test.mjs` passes at 1366×768 for unconfigured / signed-out stage / protected / read-failed, with screenshots under `evidence/recovery-overhaul-2026-12-10/`. Installed Taung walkthrough UNVERIFIED. |
| Card journal gaps | PASS (source) | `readStoredTerminalIntent` distinguishes verified absence (null) from present-but-unreadable/malformed (`unreadable` sentinel): unreadable blocks send, automatic AND manual completion, and manager reconciliation with guidance; mount initializer fails closed the same way. `reconcileNoCharge` hydrates request/fingerprint from the validated durable `sent` record after restart. New backend boundary: `terminal.intent_record` (registry + SQL 0214 `terminal_intents` + both clients) records exact request/fingerprint/amount/currency/approval/operator/device/outlet before automatic sale submission and refuses request-id reuse for a different tender; DB test `api-terminal-intent.test.mjs` passes. Sale-side SQL enforcement, provider-native recheck and physical terminal drills remain UNVERIFIED — automatic card stays disabled for release until qualified. |
| Licence catalogue pinning + trial remainder | PASS (source, undeployed) | Hosted projection (20261210120000) now resolves the licence catalogue version first and pins hospitality-pos `lodge_features` merges to feature keys known at that revision (package + entitlements + add-on catalogue), so stale/non-POS rows cannot leak. Trial-remainder policy defined and aligned: **trial continues after purchase until trial expiry** — shell `license_active` branch unions trial features while `trial_expires_at > server_time`, matching SQL 0213 `assert_feature` and trial-aware `source_posting_enabled`; after trial expiry only installed add-ons show. Hosted deployment + assignment lifecycle exercises UNVERIFIED. |

## Round-six follow-up (Taung live walkthrough EV-317: status reads + viewport)

| Item | Verdict | Evidence |
|---|---|---|
| Status-read contracts | PASS (source + isolated reproduction) | Traced and reproduced all three reads (readiness / admin recovery / admin backup) on an isolated PG17 service: readiness shape+scope valid on current schema; backup list leaked raw FS paths on missing destination and recovery status failed wholesale without the admin connection/key. Fixes: recovery status now degrades partially (filesystem evidence + explicit unknown archive/identity, `key_configured: null`); backup-list failures return sanitized `SERVICE_UNAVAILABLE` with reason codes and never fake an empty list; recovery GET failures map to an actionable 503; client `healthReady` throws normalized error envelopes (valid 503 readiness bodies unchanged); runtime encodes code+support correlation into IPC-surviving messages for the three reads; tab strips IPC prefixes, labels each failed read, distinguishes scope-mismatch from incomplete shape, and surfaces verified-not-ready blockers. Regression test `api-recovery-reads.test.mjs` passes (incl. empty-vs-failed backup list). Taung's own installed cause still needs its on-PC re-check with the support codes shown. |
| Viewport compaction + audit reason | PASS (source + rendered fixture) | Hero description/duplicate Refresh removed on the recovery tab; global reason field replaced by an in-action prompt (`requireAuditReason` in act/till-journal/operations exports, same ≥8-char audit rule); unavailable state carries the "Try again… send the support code" next step beside the cards; standby tooling/CA/PostgreSQL prerequisites collapsed under support details; packages/history/PITR/keys/coverage grouped under "More recovery details." Rendered 1366×768 fixture refreshed — protection cards are now first in the panel viewport. Smaller-window + installed captures remain UNVERIFIED. |

## Round-seven follow-up (EV-317/318 closeout items + DB outage hardening)

| Item | Verdict | Evidence |
|---|---|---|
| Database auto-restart + disk warnings | PASS (source) | Cause of the 2026-12-10 Taung outage identified: drive C: hit 0 bytes during implementer builds; `BarLocalPostgreSQL` stopped 18:19 with no SCM failure recovery and stayed down. Fixes: service watchdog (5s ping, pg_ctl restart with backoff, primary-only), disk sampling (<2 GiB warning, <256 MiB critical + readiness blocker), sign-in recovery panel with phase progress + disk warnings, installer SCM failure recovery for both services. Unit + rendered tests pass. Existing installs need the staged service update (older installed service lacks `/v1/roster` — the owner screenshot's remaining errors) and the elevated `sc.exe failure` commands or installer re-run. |
| Reporting setup (separate from licence + cloud backup) | PASS (source) | `LocalBarReportingSetup` in Settings → Subscription & Access, backed by the existing cloud-sync admin plumbing (now exposed in Modern preload). Active requires approved transport + configured + enabled + signing secret + receiver acknowledgement; all other states are labelled not-set-up/test-only/waiting. Rendered smoke passes. Hosted Resend config confirmed read-only by reviewer; delivery unexercised. |
| Sale-commit automatic tender enforcement | PASS (source) | Migration 0215 regenerates `cmd_sale_commit` from 0157 with one additive check: `terminal_request_id` present ⇒ recorded intent must match business/outlet/device/operator + exact card total, inside the sale transaction. Registry field is conditional (queued-payload hash preserved); renderer sends it only for automatic local sales. DB test passes all four cases. Found+fixed pre-existing chain bug via 0216 (`sale_lines.original_sale_line_id` never created; all fresh-chain sales failed at insert). `tab.settle` enforcement + provider recheck remain open. |
| Key custody placement | PASS (source) | Key/till exports moved into Offline recovery export; vendor-escrow (cloud) vs owner-held key file distinction stated in-place. |

## Round-eight follow-up (owner-verified gaps + app-wide self-healing)

| Item | Verdict | Evidence |
|---|---|---|
| Automatic restart ownership | PASS (source) | Watchdog is monitor-only (no pg_ctl start anywhere in service or app; ensure-start IPC removed). Windows SCM owns restart: installer sets five escalating failure actions + failureflag for both services. POS shell banner shows recovery/disk state while trading. False-alarm fix: reachable-but-unknown (older service) stays silent. |
| Disk-space enforcement | PASS (source) | Critical disk blocks all commands at the service handler (`LOW_DISK_SPACE`), readiness blocker retained, warnings at sign-in and in POS. Recovery routes (backup/copy) remain available to free space. |
| Card approval consumption + tab settle | PASS (source) | Migration 0217: consume-once `terminal_intents` (row-locked, same-transaction), same check in `cmd_tab_settle`; conditional registry field on both commands; renderer threads request id through counter and tab paths. DB test: unknown/mismatch/reuse refused on both paths, exactly the matching sales commit. |
| Reporting acknowledgement | PASS (source) | Service computes `receiver_acknowledged` from the ack watermark; UI Active requires it. Empty local passes stay "waiting". Cloud backup untouched/separate. |
| App-wide self-healing | PASS (source) | Shared backoff-retry hook with per-screen dirty guards across Sell, drawer, shift/cash-up/close, stock, customers, control, menu, team, recovery tab, settings reads, shell bootstrap/licence, panel scope, displays stale labeling. Owner's Coke screenshot root-caused: stock readiness unknown after DB outage (not an inactive product); roster fallback added for older services. |

## Round-nine follow-up (independent review of the Round 8 report, items 1–7)

| Item | Verdict | Evidence |
|---|---|---|
| SCM bounded policy + consolidation | PASS (source) | Single canonical policy in `install-service.ps1` (5 escalating restarts + final `none/0`); `install-server.ps1` applies it to PostgreSQL only; obsolete watchdog-restart comment removed. Drills on disposable Windows remain pending. |
| Disk volume classification + charge gating | PASS (source) | Shared `diskSpace.ts`: DB/WAL volume drives trading pause (readiness + command guard); backup-only volume reports in Local Recovery only. Card send probes fresh recovery state first (disk critical/DB down ⇒ not charged); stranded charges stay recoverable because consumption happens only at commit. |
| Exact tender binding | PASS (source) | Migration 0218: `binding_kind` recorded at intent time; both commit paths compare approval reference/currency/binding-kind when present (backward-compatible). Renderer threads all fields for counter and tab. DB test: split, mismatch-refusal without consumption, correct-retry commits. |
| Silent-refresh safety | PASS (source) | Hook awaits settle + stable delays; Sell light retry decoupled from tab hydration, per-scope fault clock, one-in-flight, scope-fenced applies; roster decoupled from catalogue reads with own retry/guidance. |
| Reporting receiver identity | PASS (source) | Batches stamped with receiver_url at preparation (0218); ack watermark/count/time scoped to current receiver; UI labels `last_acknowledged_at`. |
| Disk-warning collapse UX | PASS (source) | Collapsible warning (session-persisted, clears on recovery) in POS + sign-in; critical always expanded. |
| Evidence | PASS (isolated) | Builds pass; 204-`.sql` chain incl. 0218 clean; DB suite + watchdog tests pass; rendered smokes pass (recovery panel, reporting incl. no-ack, recovery overhaul); payload 2,212 files / 205 entries verified. Installed/Taung drills remain UNVERIFIED. |

## Round-ten follow-up (independent review of the Round 8 report)

| Item | Verdict | Evidence |
|---|---|---|
| SCM bounded + consolidated | PASS (source) | One canonical policy (5 escalating restarts + final `none/0`) in install-service.ps1; PostgreSQL-only application in install-server.ps1; obsolete comment removed. Disposable-Windows drills pending. |
| Disk classification + charge gating | PASS (source) | DB/WAL volume alone pauses trading; backup-only reports in Local Recovery. Pre-charge readiness probe; stranded approvals recoverable until commit. |
| Exact tab/quote binding | PASS (source) | 0219: tab_id + quote_hash stored and enforced for post-cutover intents on both paths; renderer threads all fields. DB test incl. wrong-tab and rollback-retry. |
| Silent-refresh safety | PASS (source) | Hook awaits settle/stable delays; Sell light retry decoupled from hydration, per-scope fault clock, scope-fenced; roster decoupled. |
| Reporting provenance | PASS (source) | Receiver stamping + explicit rebind (0219) + send-time stamp guard; 0220 restores 0080 outlet-scoped bodies regressed by regeneration (caught by api-cloud-sync). Ack scoped to current receiver. |
| Disk-warning collapse UX | PASS (source) | Session-persisted collapse in POS + sign-in; critical always expanded; clears on recovery. |
| Evidence | PASS (isolated) | Builds pass; 206-`.sql` chain incl. 0219/0220 clean; DB suite (sale enforcement, cloud-sync, recovery reads, intent, staff, period-close, PIN) passes; watchdog tests pass; rendered smokes pass (recovery panel with honest reconnecting copy, reporting incl. no-ack, recovery overhaul); payload 2,214 files / 207 entries verified. |

## Round-eleven follow-up (independent verification of EV-323)

| Item | Verdict | Evidence |
|---|---|---|
| Authoritative tab binding | PASS (source) | 0222: tab settle compares recorded tab_id to locked `v_tab.id`; sale derives kind from its own tab pointer; new intents require complete binding in registry + SQL; refusal copy no longer instructs re-charge. DB test: cross-tab (C intent vs D settlement) refused unconsumed, then C commits. |
| Sell outlet/roster independence | PASS (source) | Light retry re-reads outlets independently (scoped, selection-preserving, fenced) and roster separately; per-read settled outcomes; per-scope fault clock. |
| Reporting atomic claim | PASS (source) | 0221: destination claimed+stamped atomically at mark-uploading (mismatch refused, stale claim reclaimable); rebind excludes in-flight batches; worker verifies claimed stamp before dispatch. 0220 restores 0080 bodies with provenance patches (cloud-sync suite green). |
| UI truth + disk collapse | PASS (source) | “Reconnecting…” copy for unconfirmed outages; restart language only for verified recovery. Collapsible warning verified in source (prior round). |
| Evidence | PASS (isolated) | Builds pass; 208-`.sql` chain incl. 0219–0222 clean; DB suite passes (sale enforcement incl. cross-tab, cloud-sync, recovery reads, intent, staff, period-close, PIN); watchdog tests pass; rendered smokes pass; payload 2,216 files / 209 entries verified. |

## Final integration

- Crosswalk: this tracker is the §8.4 matrix for this pass. Full A01–A32/WP0–WP8 crosswalk and 1366×768 visual checks: UNVERIFIED.
- Merge preview: intentionally untouched. Staging area, marketing site, protected profiles/grants/journals and customer data preserved. No commit/push/publish/signing/hosted rollout.
- First-customer decision: **still NO-GO for general release** until per-PC qualification (§4.3/§8.3: clean install/upgrade, authenticated Manage PIN, first product + opening stock, paid sale, staff/PIN/operator, tab, both cash models, lost-response idempotency, stock, close, device checks) passes on a customer-class PC with the staged payload above.
- Manual impact: see `docs/bar-manual/remediation-impact-2026-12-10-first-customer-audit.md`.
