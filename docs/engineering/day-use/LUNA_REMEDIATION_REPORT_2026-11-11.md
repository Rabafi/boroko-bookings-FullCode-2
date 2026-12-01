# Day Use remediation report — 2026-11-11

**Disposition: partial local remediation; still NO-GO for customer trading.** The application fixes below are in the shared working copy and the relevant client/main-process regressions pass. Server enforcement is still only proposed, reporting remains incomplete, and this pass did not execute SQL, sign in to a live environment, deploy, or repeat the independent Edge browser probes. Please independently review the code and evidence before considering any next server step.

## Findings

| Finding | Disposition in this pass | Remaining acceptance |
|---|---|---|
| R01 durable marker write | **Client/main fixed and regression-tested.** Financial marker writes use strict cache persistence. A real missing-directory write failure propagates and prevents `charges.add` dispatch. | Test rename/fsync failure on supported install storage and process restart. The result only says “not sent” when the checkpoint precedes dispatch; network ambiguity remains ledger-check/retry territory. |
| R02 queued tender reassignment | **Renderer/main guarded.** Queued/uncertain recovery no longer offers clearing; main tender writer and settlement block pending/queued markers; shared clear helper also refuses queued/unknown states. | Server update RPC must reject tender reassignment when a booking-charge receipt is pending or uncertain. No supported server cancel/reconcile RPC exists yet. |
| R03 pinned booking revision | **Main booking writer corrected.** An explicitly present `expected_updated_at: null` stays null; only an omitted property may resolve from cache. Offline booking creation no longer overwrites the pinned argument. | Exercise through actual queue replay and authoritative RPC receipts, including pending booking dependencies and an ambiguous success. Server contract is unapplied. |
| R04 duplicate offline stock reservation | **Client/main fixed and regression-tested.** A saved local operation ID is recovered before availability and inventory checks; matching retries reuse the entry and stock reservation, while changed payload reuse fails. | Prove queue restart/replay and server inventory conservation with a disposable database. |
| R05 committed-create replay | **Unsafe client shortcut removed.** Online retries now go to `add_pool_day_use`; offline local retries compare a saved signature before reusing the local operation. | The draft still does not provide a durable concurrency-safe operation receipt independent of the entry row/deletion. Server payload hash and identity acceptance remain open; existing-row retry/full-slot and changed-payload server cases are not certified. |
| R06 queued-charge lifecycle | **Main flow improved.** The booking-charge writer stores the dependent Day Use tender update in the same main-process queue flow, regardless of current connectivity. Replay advances durable markers for the booking receipt and dependent entry update; confirmation does not downgrade a replayed `posted` marker. | Queue persistence is not a single atomic multi-item write; verify crash windows, restart, dead-letter/retry outcomes, date eviction, and real reconnect/replay. The server acceptance is still required. |
| R07 setup concurrency | **Client now fails closed and calls CAS RPC.** An omitted loaded revision is rejected; read-then-upsert was removed. | `save_day_use_config` exists only in the new proposed SQL draft. Validate role/capability, all configuration fields, conflict recovery and concurrent first-save/edit behavior against a disposable database and signed-in session. |
| R08 proposed SQL | **Draft corrected in part, remains NOT READY.** Payment-only updates preserve omitted status; status values and a supplied expected revision are checked; one-off activity names remain supported; resolver helper grants were restricted. | Update operation receipts/idempotency payload hashes are not completed. Reopen rules/resources and create resource overlap remain incomplete. Inventory stock valuation/reversal conservation and delete/replay-after-delete receipts remain unproven. Do not apply either SQL draft. |
| R09 accessible routine form | **UI improved.** Entry dialog traps Tab and restores focus; recovery tender has an explicit label; activity/session layout stacks on narrow screens; resources, pricing/deposit overrides, and extras are disclosed as optional details. | Independent Edge browser review was not rerun because the supplied verifier writes into reviewer-owned evidence. Confirm focus behavior and 390px layout with a new isolated evidence destination before sign-off. |
| R10 typecheck scope | **TS2862 fixed and scope renamed accurately.** `typecheck:day-use` now runs shared helpers plus `typecheck:day-use-marker-cache`; it does not claim to typecheck pool, bookings, setup writers, or React. | Add a clean, appropriately scoped check for the other changed files without inheriting unrelated project-wide type errors. Renderer has no separate React typecheck in this pass. |
| Reporting | **Local estimate narrowed.** Desktop Day Use projection selects status and excludes cancelled, booking-charge, pending, queued, and explicitly uncertain/voided lifecycle rows where represented. | This does not distinguish cash actually received from recognized revenue; desktop SQL report functions remain unchanged, and PWA/SQL reports, void receipts, ownership and cross-period allocation need a shared reconciliation contract and acceptance cases. Do not claim reporting closed. |

## Changed files

- Runtime: `src/main/domains/cacheStore.js`, `src/main/domains/dayUseChargeMarkers.js`, `src/shared/dayUseCharge.js`, `src/main/domains/pool.js`, `src/main/domains/bookings.js`, `src/main/domains/infrastructure.js`, `src/main/domains/dayUseConfig.js`, `src/renderer/src/components/DayUse.jsx`, `src/shared/dayUseReporting.js`, `src/main/domains/reports.js`.
- Regression coverage: `tests/day-use-audit-remediation.test.mjs`, `tests/day-use-charge-marker-behavior.test.mjs`, `tests/day-use-charge-revenue-invariant.test.mjs`.
- Typecheck naming/scope: `package.json`, `tsconfig.typecheck-dayuse-main.json`.
- Proposed server contracts: `docs/engineering/day-use/proposed/20261111120000_day_use_server_authority.sql`, `docs/engineering/day-use/proposed/20261111160000_day_use_config_compare_and_swap.sql`.
- Handoffs: `PROJECT_STATE.md`, `docs/MOKOLODI_LODGE_DAY_USE_PLAN_AND_STATUS.md`, and this report.

The independent review, original probe scripts and original evidence folders were not edited. Unrelated mixed-worktree changes and deletions were preserved. No Bar customer manual change is required: this is Lodge Day Use only.

## Verification

- `npm.cmd run test:day-use` — **180 passed, 0 failed**. Includes real marker-cache disk failure, duplicate offline stock reservation and main tender-guard regressions, plus existing Day Use behavioral tests.
- `npm.cmd run typecheck:day-use` — **passed** (shared helpers and marker-cache dependency graph only).
- `npm.cmd run test:day-use-main-load` — **passed** (main Day Use bundle loaded and exported `addPoolDayUse`).
- `npm.cmd run build` — **passed** (Lodge production build; existing chunking warnings only).
- `npm.cmd run test:inventory-offline-sync` — **passed**.
- `npm.cmd run test:offline-pos-critical` — **passed**.
- `npm.cmd run test:financial-integrity` — **passed**.
- `npm.cmd run test:offline-queue-critical` — **failed on an unrelated existing Conference UI assertion** expecting `window.api.conference.delete(id)`; its actual Day Use dependency graph was not implicated.
- No independent browser rerun, SQL execution, disposable DB acceptance, live signed-in acceptance, linked production schema check, migration application, deployment, release, customer setup, commit, or push was performed.

**Release status:** NO-GO remains. Keep both proposed SQL files outside `supabase/migrations/` until database-owner review, executable disposable-fixture acceptance, signed-in acceptance, and independent review close the remaining gates.
