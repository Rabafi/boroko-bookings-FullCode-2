# Incremental monitor — 14 November 2026, login follow-up

Retained Luna cursor: `0542f61c-88f6-4bde-9b26-ccb2088a18ef:8`. Active implementation turn: `01a1d72d-2984-7833-b4bf-a1241c91cdd7`. Luna has resumed; the earlier usage-limit stop is historical. Latest commentary prioritizes the user's three login issues, preserving the saved profile and running process, before returning to remaining workflows. No completion/handoff was claimed, so no duplicate full-plan final review was performed.

## Human-reported login issues

The reviewer traced and, in the preceding human-requested turn, sent Luna the email-only login, ineffective Back navigation and missing `update:check` handler findings. No additional cross-chat message was sent by this heartbeat. The source was changing during inspection; do not call these fixes complete or assume the already running app includes them.

At the inspected pre-fix boundary, the signed-out local shell mounted Login regardless of the hash route; the local-mode main startup returned before the generic updater registration, and its IPC fence also excluded generic updater calls. Fixes must retain the authority fence and preserved workspace/journals. Main login email-only does not authorize removing Manage PIN or server approvals. Desktop software update is distinct from a local PostgreSQL/service upgrade.

The subsequent human question about first-time Restaurant access was answered from `Welcome.jsx:87`, `Login.jsx:231-239` and `authLogin.js:855-895`: online sign-in can discover memberships and establish a local profile without an existing saved session. Source support is not rendered first-time sign-in acceptance. The Back handoff must make this path reachable without sending Bar credentials to hosted auth.

## Stable payroll slice

Commit `3a1bd4c9cd7307abc57259c59487958e42f95c88` exists and contains eleven payroll/service/route/test files. Current checkout is **codex/lodge-event-invoices-20261106**, and its locally stored origin tracking ref equals this commit. This supports local tracking-ref parity only; no network remote query was performed. Do not report that this commit was pushed to `codex/bar-local-first-continuation`: that other local branch has a different tip and is eight ahead of its own stored origin ref.

Independently executed `node --test tests/bar-local/bar-local-payroll-api.test.mjs`: **4/4 pass**, no skips, 467 ms Node test duration. This small synthetic adapter test needs no PostgreSQL, browser, app restart or customer data and was used instead of another database/build batch. It covers scoped list/detail reads, different-outlet rejection, exact saved operation retry after ambiguous creation, and retaining approval on ambiguous finalisation. These are mocked bridge tests, not server-role enforcement, real restart recovery, rendered acceptance, or a complete payroll workflow.

Source `services/bar-local/db/migrations/0092_payroll_run_detail_query.sql` first delegates to the previous scoped query dispatcher, then attaches employee reference/amount lines to one returned payroll record, constrained by returned business/outlet scope. `RestaurantPayroll.jsx` selects a local implementation for local authority. Its local draft entry explicitly expects externally calculated figures and exposes prepare/finalise; payment and filing stay `external_required`. This remains a bounded posting slice, not proof that the original full employment/time/calculation/payment/export workflow has local parity. Full software and customer-readiness verdicts remain partial/unestablished.

Reviewed hashes:

- `src/renderer/src/components/restaurant-accounting/barLocalPayrollApi.js`: `5A3FD8BD840B2D7F265AC45EE0C59D5C1D6CE2E052B64D399E1AF05058138B14`
- `tests/bar-local/bar-local-payroll-api.test.mjs`: `CAF6374FC5531B082892C893C441C60BCFFE68C53089B45BE1C14A765B856A48`

## Boundaries and retained next steps

Process command-line inventory was unavailable under the sandbox (`Get-CimInstance` access denied); no elevation or process manipulation was attempted for that inventory. No database test, credential submission, live endpoint probe, upgrade, cleanup, product edit, app restart, commit or push was performed. The pre-existing dirty shared worktree and unrelated Lodge work were preserved. Manual impact: none from this internal review; customer-visible login changes need Luna's internal impact record, with PDFs/hosted/physical-PC work still deferred.

Previous service repair remains unverified by this checkpoint; there is no new installed upgrade acceptance in the inspected snapshot. Retain earlier evidence and remaining original-page, add-on, switching, recovery and A01–A32/64-feature/WP0–WP8 acceptance work. No new actionable failure or completion beyond the already user-reported login issues warrants another notification. Continue the existing hourly monitor.

## 02:35 Africa/Gaborone hourly follow-up

Cursor advanced to `0542f61c-88f6-4bde-9b26-ccb2088a18ef:9`; same active implementation turn, no completion or attention state. Human-approved scope now includes staged switching improvements: immediate named transition feedback and recovery, then a persistent window/neutral chooser with isolated workspace lifecycle, preserving saved data, credentials and journals. That implementation was explicitly handed to Luna during human turns. No unsolicited heartbeat message was sent to another chat.

New commits exist: `a0bf095e` (login/workforce) and `6c5c1b89` (chooser/update status). EV-248/EV-249 distinguish their source tests from the running app and record desktop update support and same-window switching as pending. The previous misleading red redirect-to-service-updates message is superseded in committed source by truthful unsupported desktop-update status and removal of the dead local-login update action. This is **not** implemented desktop updating. EV-249 records the browser check as blocked by its configured Chromium executable; do not turn that into rendered acceptance.

Independently ran `node --test tests/bar-local-chooser-entry.test.mjs tests/bar-local/desktop-update-status.test.mjs`: **17/17 pass**, no skips, 539 ms Node test duration. These use synthetic owned temporary metadata fixtures / direct handler dispatch. They verify credential-free name/completion display hints, no readiness promotion from unreadable encrypted data, malformed-summary handling, exact draft linkage and preservation, and explicit unsupported updater status without a successful/latest-version claim. They do not exercise installed safeStorage/DPAPI, real main/preload updater invocation, relaunch delivery, or the user's visible Rabafi card. No database/browser/build batch was added.

`chooserEntry.js` now accepts a credential-free `chooser-summary.json`, retaining `recovery` authority state when protected records cannot be read. Child runtime / saved setup code publishes this summary after reading its own saved state; legacy backfill therefore still needs the updated owning context to open. No reviewer backfill or access to the customer's saved files occurred.

Inspected current handoff code: relaunch scheduling waits 150 ms before quit, and synchronous scheduling errors can restore the previous workspace-choice marker. This does not prove target-process readiness or recovery from a later startup failure. The process-start authority design and restarts remain present in the committed slice. `electronRuntime.js` was already dirty again during this check, so avoid treating these observations as final stage-two implementation or running another source-coupled runtime batch while Luna edits it. No new independent failure beyond the already reported, explicitly pending switching/updater scope was established. Original full-plan and installed-service acceptance remain open; keep monitoring quietly.
