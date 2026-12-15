# Verification and handoff evidence

14 December 2026 · Windows, Node v24.14.0, checkout HEAD b3fcd9e4 with extensive unrelated local changes. Scope is the checked-out desktop master workspace. All implementation tickets are open pending evidence from the implementing model. This review modified planning documents only. No manual update required for this internal audit. No installed Electron certification, production access, credential changes, payments, customer messaging, remote publication, migration application or live recovery was performed.

## What ran

- Mounted the actual AdminCentral React tree and local stylesheet using esbuild, PostCSS, Tailwind and headless Chrome through Playwright. All data came from a fictional in-memory bridge. Intercepted the synthetic document and blocked other page requests. The harness does not exercise actual Electron IPC, installed authentication, RLS, connectivity or provider behaviour. It deliberately enters a fake signed-in shell.
- Check-pages observed **50 view and interaction states** twice, at 1366×768 and 1024×640. Check-states exercised **7 additional states** at both sizes, including rejected reads and a simulated negative response to a bulk action. That makes 114 records, not 114 independent pages. The latest complete runs generated 57 screenshots at the wider size, with measurements for both. The separate earlier Reproduce-UX probe covers the A → B race, open profile navigation and failed refresh.
- [Screen register](Screens.csv) records visible field and button counts. The field heuristic checks native label association and aria-label or aria-labelledby, not the entire accessibility tree. Buttons below 32 px are review candidates. Counts include shared chrome and repeat across states. An inner box with overflow is a layout clue, not proof of inaccessible content. Notice Companies at 1024, where the measured 878 px content has 736 px available and only 428 px when detail is open. The shell did not exceed the viewport in that run.
- In the 50-state run at 1366 px, 17 states had at least one unassociated field by that heuristic, with 51 appearances in total. Assignments had 10 of 10 and email configuration 6 of 7. Separate initial observations measured 27 of 38 company buttons below 32 px and 2,307 px of content in Licensing. Fixture dates, scroll positions and counts vary. A build warning identified an existing duplicate lost_found.manage key in src/shared/accessControl.js 176 and 224. Verify the canonical label separately and avoid changing unrelated roles in this patch.
- Diagnostic scripts can exit zero while showing a bug. The React section boundary can catch an error without a pageerror event. Search the body excerpts and inspect images as well as exceptions. The harness uses legacy section aliases via window.__adminNavigate for coverage and may navigate through Activity between views. Call lists are therefore chronological diagnostics, not isolated load counts. Use user-visible controls in the final assertions. Some bridge methods fall back to empty arrays, so lack of data in a picture cannot establish product behaviour.

## Reproduce locally

From the checkout root with installed project dependencies, set $cc to the absolute path of the extracted Command-Central-implementation directory. The repository documentation copy excludes runnable photography scripts and PNGs. The ZIP contains them. Use the approved local Chrome executable or set CC_REVIEW_CHROME. Leave CC_AUDIT_OUTPUT unset to create a unique temporary output folder per run. Use synthetic, offline fixtures only.

```powershell
node (Join-Path $cc 'Check-pages.mjs')
node (Join-Path $cc 'Check-states.mjs')
node (Join-Path $cc '../Command-Central-review/Reproduce-UX.mjs')
```

| Evidence in ZIP | Required comparison after changes |
|---|---|
| Rendered/company-activity-1366.png, fleet-push-1366.png and lead-failure-1366.png | No error boundary. Confirm expected heading and working retry or cancel. |
| Rendered/fleet-link-1366.png and Rendered/results.json | Assert the second customer's ID and title. No unhandled event. The screenshot alone cannot prove this. |
| Command-Central-review/detail.png and delayed-response.png | Inspect after B resolves and after A resolves. No discarded scope may appear at any frame. |
| Command-Central-review/failure.png and profile.png | A failed source has explicit freshness. Selected case and Back lead to the right records. |
| States/results.json and States/*-1366.png | Refused lookup reports an error, Today shows source unavailable, row 100 is found, a rejected batch remains visible and both trash icons are removed or replaced with authorised reviews. |

## Tests actually run

The first Node sweep passed 172 of 176. The admin company month test requires Node module mocks. Rerunning the same 21 files with that runtime flag passed **173 of 176** with no skips. The Command Central regression file passed 36 of 36 within the larger set. Do not add it again to the total. See [individual outcomes](Results.csv). The three remaining failures are test observations. Establish contract behaviour before diagnosing a regression.

```powershell
node --test --experimental-test-module-mocks --test-concurrency=1 --test-reporter=tap tests/admin-company-stats-month-window.test.mjs tests/command-central-regression.test.mjs tests/commercial-catalog-authority.test.mjs tests/commercial-entitlement-overrides-sql-contract.test.mjs tests/commercial-entitlement-overrides-wiring.test.mjs tests/license-feature-argument-limit.test.mjs tests/product-commercial-separation.test.mjs tests/release-approve-artifact-renderer.test.mjs tests/release-architecture.test.mjs tests/release-automation-ipc.test.mjs tests/release-automation.test.mjs tests/release-behavior.test.mjs tests/release-discovery-service.test.mjs tests/release-gated-updater.test.mjs tests/release-safe-install.test.mjs tests/starter-recovery-behavior.test.mjs tests/starter-recovery-sql-contract.test.mjs tests/starter-recovery-workspace.test.mjs tests/subscription-usage-limits.test.mjs tests/support-inbox-operation-idempotency.test.mjs tests/preload-api-equivalence.test.mjs
```

| Existing failure | First useful clue | Required investigation |
|---|---|---|
| tests/preload-api-equivalence.test.mjs | Actual API includes admin.applyReleaseAction beyond the source preimage | Independently compare exposed signatures, order and grants. Exercise real main handler and ordinary forbidden user with isolated stubs. Refresh the approved contract only after validating the change. Never remove a required gate to match a snapshot. |
| tests/release-behavior.test.mjs | A source matcher expects a direct state.supabase.rpc call to create_pos_order_v3 | Follow the current POS adapter and test its actual request and stable replay semantics. Determine whether behaviour moved. Preserve the failing assertion until equivalent evidence exists. |
| tests/support-inbox-operation-idempotency.test.mjs | PWA source matcher expects a specific operation_id fallback expression | Trace queue enqueue, persisted row, reload and flush through the present adapter. Drop a synthetic success response and prove one committed message with the same key. Cover older payloads. The regex failure alone proves no duplicate. |

## Reading the technical indexes

Functions.csv was generated by parsing 22 renderer and shared files. It contains 269 named entries, 105 hook callbacks, 524 other callbacks, 344 JSX callbacks and 163 JSX references. The local calls column samples the first eight syntactic calls and excludes nested functions. Repeated bindings are deliberate. Its owner and page columns are a starting point for the case-specific manual findings. The general Login view, App shell branch, backend and dormant alternate release components are outside this function count. Entry references are in CC02.

Bridge.csv maps 112 methods to preload and main lines, including currently dormant code. Direct gate names are textual hints. An empty gate cell is not proof of unrestricted access. Check wrapped and shared callers. Aliased notification methods use database.js 721–722. getInvoicesByLodge delegates to getClientBookingInvoices at finance.js 125–150. Verify the 500-row limit before presenting totals. Ten methods have no inferred domain row. Trace them as follows.

- Export dialogs and document generation live in main/index.js 7005, 7031 and 15055. The recovery file picker is at 9404. Check the window, actor and request in each handler.
- Elevation status uses main/index.js 6367 and main/commandCentralAuthorization.js. External URL handoff uses main/index.js 8102. Do not claim delivery from opening a protocol handler.
- Mail configuration, save, test and invoice mail use main/emailNotifications.js 83, 95, 277 and 492 via main/index.js 7265–7290 and 6980. Verify master versus lodge role dispatch before enabling changes.

The SQL candidate column is a lexical scan of current supabase/migrations create-function declarations. It cannot establish overload resolution, later drops, wrapper selection, effective grants, dynamic RPC calls or deployed state. PROJECT_STATE.md records the 20261204100000 release schema as applied on 4 December. The release automation runbook still says local and undeployed. The ship runbook lists the gate. **Live status was not independently verified here.** Do not reapply SQL from documentation. Before an authorised rollout compare the actual migration ledger, definition hashes, policies and grants read-only and reconcile the runbooks. Preserve independent schedule, client and publication decisions.

## Release evidence still required

1. [Acceptance](Acceptance.csv) contains 52 proposed scenarios. For each applicable action from Actions.csv add the actor, route, visible state, submitted payload, operation reference, ledger or audit count, failure branch and expected return route. Every case needs a real assertion. The screenshot scripts are diagnostic inputs.
2. Use isolated databases with fake identities and inert transports. Verify clean install, upgrade with outstanding operations, two concurrent sessions, old bridge versions, offline, device switch and restart. Check actual database state. A script targeting a configured database or a real tenant is outside this audit.
3. Re-run the Node sweep, affected contracts and current scripts in package.json. Where applicable use npm.cmd run test:commercial, npm.cmd run test:release-architecture, npm.cmd run test:release-behavior, npm.cmd run build and npm.cmd run build:hospitality-pos. Inspect the selected product script before running. Check Bar scope with npm.cmd run test:bar-guides and npm.cmd run test:bar-guide-behavior when relevant. These future runs are distinct from the reported test sweep.
4. Verify signed desktop behaviour, authorization and loss of network with a controlled lab. Network capture must prove zero outbound attempts from installed local Bar with sync disabled. With sync enabled confirm only approved sync traffic and authorised stored projections. For changed Bar screens update guides and offline packaging before release.
5. Record versions, command, timestamp, capabilities, fixtures, before and after, immutable receipt and rollback. No release based solely on source, screenshots, green parser checks or planned work.
