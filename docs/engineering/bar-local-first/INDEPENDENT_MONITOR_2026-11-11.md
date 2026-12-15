# Hourly independent Bar monitoring — 11 November 2026

Incremental review only; Luna remains active. This is not the final plan-wide completion review. Ignore the unrelated Lodge update as the user directed.

## Retained monitor state

- Target: local chat `01a158f2-c8e3-7fd3-a7c8-567ce4a2310f`.
- Latest compact snapshot cursor: `93cc3e12-8e58-430c-9eae-e0e75fd8371d:2` (prior cursor reset by provider).
- Active implementation turn: `01a1ca2a-fc4c-78b3-99ca-8062dcf729b3`; no completion/handoff observed.
- Source commits present: vouchers `44553f8c`, recipes `b5fceb0a`, Purchasing `9be23ade`. Presence is verified; push, installed acceptance and database behavior are not established by these commits.
- Purchasing was changing during this check; its new claims are retained for the next stable review. Do not race active implementation tests.

## Independent execution

`node --test tests/bar-local/bar-local-recipes-api.test.mjs tests/bar-local/hpos-voucher-api.test.mjs`: **7/7 pass**, exit 0, no skips. These are synthetic adapter checks, not PostgreSQL or Electron IPC acceptance.

Executed `evidence/independent-2026-11-11/voucher-browser-probe.mjs` with installed headless Chromium. It bundles the actual `RestaurantGrowthControls.jsx` and actual voucher adapter with synthetic context/bridge data and an isolated browser context. Exit 0 means the diagnostic reproduced the defects below; it is not a workflow acceptance pass. Results: `evidence/independent-2026-11-11/voucher-browser-results.json`.

Unauthenticated, nonmutating loopback checks: `GET /v1/health/live` **200**; empty JSON/no credentials `POST /v1/manager-pin/verify` **404**. The loaded service still lacks that route. This does not check the user's PIN or establish authenticated catalogue readiness. The previously reported incompatibility remains; no backup or repair completion was established here. The user's existing approval for Luna's scoped backup/upgrade remains valid.

## New actionable findings

### R1 — P1: unresolved voucher operations have no recovery handoff after reopening

`src/renderer/src/components/restaurant/RestaurantGrowthControls.jsx:14` always initializes a blank gift form; lines 18–19 load only the voucher list. The page never hydrates/displays the saved intent exposed by `hposVoucherApi.js:59`, and its submit path at line 26 depends on the entered details matching the saved payload (`hposVoucherApi.js:65–67`).

Reproduction: issue a synthetic voucher, return an unknown outcome, confirm its saved operation, reload the actual page. Both code and amount become blank and there is no retry/recovery control. Entering another voucher returns "A different voucher operation is unresolved" and sends no new command. The retained financial operation remains protected, but the operator must remember the exact original code/value/expiry to recover; the interface offers no supported handoff after restart. Adapter tests retry with the original in-memory input, masking this gap.

Required correction: on entry load and display the scoped pending operation, restore immutable original details and offer explicit same-operation retry/status recovery without a new approval or operation ID when the journal already owns the command. Preserve the original journal; never clear an ambiguous operation merely to unblock issuing. Cover reload/reopen, approval pending, committed-but-response-lost, refused, changed payload and unrelated open intents in actual rendered tests. No real manager PIN should be stored or prefilled.

### R2 — P2: failed voucher reads are presented as a verified empty ledger

`RestaurantGrowthControls.jsx:18–19` starts `load()` without a catch/loading/error state. Line 27 interprets the initial empty array as "No local Bar vouchers have been issued for this outlet."

Reproduction: reject the actual page's synthetic local query. Chromium reports an unhandled page error, while the visible page still says no vouchers exist and displays no load failure. The adapter correctly rejects the read, but the component hides that failure. Existing balances/liabilities can therefore be mistaken for an empty ledger.

Required correction: distinct loading, verified-empty, loaded and unavailable states; catch initial/refresh failures, show actionable retry and do not present stale/failed reads as complete authoritative data. Test failure on entry and after a previously successful load, scope switching and recovery. Preserve the local cloud fence.

## Coverage and limits

| Slice | Status | Evidence |
| --- | --- | --- |
| Recipe adapter scope/snapshot/retry checks | PASS within synthetic adapter scope | 4 executed cases |
| Voucher adapter scope/saved-operation checks | PASS within synthetic adapter scope | 3 executed cases |
| Original voucher page restart recovery | FAIL | R1, actual React + synthetic bridge |
| Voucher page failed-read state | FAIL | R2, actual React + synthetic bridge |
| Installed Manage PIN route | FAIL / unchanged | HTTP 404, liveness 200 |
| Purchasing workflow | UNVERIFIED this checkpoint | Active implementation; new commit noted |
| Installed original screens/real journal/HTTP/DB walkthrough | UNVERIFIED | No saved-user mutations or credentials used |
| Overall original interface restoration and A01–A32/64 features/WP0–WP8 | PARTIAL / not complete | Historical evidence retained; no completion claim |

No database suite was started: process inventory via CIM was denied, and no competing active test or process was stopped. No app restart, product remediation, customer database access, credential entry/reset, hosted action, cleanup, commit or push occurred. Only reviewer evidence was added. No messages were sent to other chats during this heartbeat. PDFs/guides, hosted work and physical-PC/hardware qualification remain deferred as directed; these deferrals do not close software gaps. Manual impact: recovery/error guidance must be assessed by the implementer when fixing R1/R2; this review changes no customer workflow.

## Reviewed source hashes (SHA-256)

- `RestaurantGrowthControls.jsx`: `AE94E0C83787AA57E3E6D1BAE54DB3CEF06951A1CEA99EE608E91344E41CBAC3`
- `hposVoucherApi.js`: `1224749CB121FBAB2478F55F640B466669B8097092BFFFCC075B45E529E8A8B0`
- `barLocalRecipesApi.js`: `8EBDDF1D234AD7385F044A4AB15ED0E47501EDD3B5673333EE4AAB88CB71E3A3`

Software verdict: changes required; restoration remains in progress. Customer readiness is not established. Continue hourly monitoring with the retained cursor; pause only after the genuinely completed takeover receives its final independent review.
