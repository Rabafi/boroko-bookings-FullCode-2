# Retained interrupted-check finding — 13 November 2026, 18:23 Africa/Gaborone

This records evidence obtained in the interrupted 12:55 review and rechecks source/status at the 18:23 heartbeat. It is incremental, not a duplicate final plan-wide review.

## Target status

The compact snapshot reports Luna's chat `01a158f2-c8e3-7fd3-a7c8-567ce4a2310f` as **notLoaded**, its last turn `01a1d41c-57e9-7d21-a542-47444c228042` **interrupted**. Latest retained cursor: `0542f61c-88f6-4bde-9b26-ccb2088a18ef:1`, unchanged from the prior snapshot. No new Bar completion/handoff, installed repair result or repair logs were found. The maintenance directory contains the prepared helper only. This is lack of established completion evidence, not proof that no external actor ever changed the installation.

## P1 — prepared upgrade helper cannot reach its backup

File: `.tmp/bar-local-maintenance/upgrade-saved-install.ps1:54`.

The new `Invoke-Psql` function declares a parameter named `$host`. PowerShell names are case-insensitive and `$Host` is a read-only automatic variable. Calling this function fails during parameter binding. Its first call at line 149 precedes backup dispatch at line 170, so the prepared workflow cannot complete its initial cluster verification or create the promised backup.

Independent Windows PowerShell execution in the interrupted review extracted **only** that function from its AST and supplied a fake program which would throw if invoked. Actual result:

```json
{"error_type":"VariableNotWritable","message":"Cannot overwrite variable host because it is read-only or constant.","program_called":false}
```

No real process, SQL, credential read, elevation, backup, restore or upgrade was called by the probe. The current helper hash remains unchanged: SHA-256 `8061C4A65062265E33437842379ACDE12B37FA5551830C8BA49B33C72A499C02`. The defect therefore remains in the inspected source; no duplicate test execution was needed. A repeatable standalone probe is retained at `evidence/independent-2026-11-13/upgrade-host-binding-probe.ps1`. Exit success from this diagnostic means the **bug was reproduced**, not that maintenance passed.

Required correction: rename the parameter and its references to an ordinary name such as `databaseHost`; audit the helper for other reserved PowerShell variables and exercise the actual helper's preflight bindings against stubs. Then complete the already-approved verified backup/restore and scoped in-place upgrade with rollback evidence, preserving Rabafi and credentials. Do not bypass backup verification or treat this as a new need for permission. Do not infer Manage PIN acceptance from source route presence.

## Executed narrow regression and its limits

During the interrupted review, `node --test tests/bar-local/windows-preserve-pg-configuration.test.mjs` passed **2/2**, exit 0, no skips. It checks source structure for the preserve-configuration branch and saved retention/topology values; it does **not** invoke the maintenance helper. Thus it misses the reproduced binding failure. The author's earlier combined run had a failed source assertion and a skipped voucher browser check; the current independent 2/2 supersedes only the narrow preserve-configuration result, not real upgrade acceptance. The earlier independently executed voucher browser 1/1 closure remains retained in `INDEPENDENT_MONITOR_2026-11-13_1052.md`.

Installer source `services/bar-local/packaging/windows/install-server.ps1` was also inspected. The newly added switch skips PostgreSQL configuration rewriting on explicit upgrade, while preserving selected saved service-environment values and allowing backup task registration to be skipped. This is source evidence only, not proven preservation of a running customer's configuration, rollback, backup schedule or secrets.

## Review status and boundaries

Software completion remains **PARTIAL / changes required**; customer readiness remains unestablished. Original workflow/add-on and installed acceptance gaps listed in the earlier 13 November report remain open unless superseded by later verified evidence. A final full A01–A32, 64-feature and WP0–WP8 follow-up is not complete; retain progress across future runs rather than relabeling the historical coverage as current acceptance. Do not pause the heartbeat on the strength of an interrupted turn or this incremental record.

No product edits, running app/service interruption, customer database connection/mutation, hosted action, competing database test, cleanup, commit/push or message to another chat was performed. The user-deferred PDF/guide, hosted and physical-PC/hardware boundaries remain unchanged. Manual impact: no customer workflow change by this internal review.

## 19:19 follow-up — unchanged

The next hourly snapshot retained cursor `0542f61c-88f6-4bde-9b26-ccb2088a18ef:1` with `changed:false`, chat `notLoaded` and the same interrupted turn. The upgrade-helper and voucher-page hashes match the recorded reviewed versions; no maintenance result/log was added, and the evidence log still ends at EV-245. Reused the existing bug reproduction and voucher acceptance evidence rather than rerunning unchanged tests. No new completion or actionable change was established; no additional user alert or chat message is needed. The existing hourly heartbeat remains active.

## 20:27 follow-up — unchanged

Compact snapshot, retained cursor, last interrupted turn, reviewed helper/page hashes, maintenance file inventory and git tip remain unchanged. Bar evidence-log and technical-plan metadata also show no new checkpoint. No stable new claim requires execution; prior tested evidence is retained. No duplicate tests, app/service actions, other-chat messages or repeated alert were made. Continue the existing hourly monitor.

## User-directed continuation — Luna resumed

After the user's direct “go on”, the compact snapshot reports active turn `01a1d658-b295-7ce0-b574-06791c3cce29`, cursor `0542f61c-88f6-4bde-9b26-ccb2088a18ef:2`. Luna's new commentary says it is continuing the saved-service repair and remaining workflows with backup/restore gating. The helper hash remains the same failing version; no maintenance result appeared. No duplicate tests were run. Under the user's standing explicit instruction to tell Luna to finish these items and this continuation, the precise binding failure, safe reproduction/report and required correction were successfully delivered to that existing chat. This was a user-directed handoff, not an unsolicited heartbeat message. No product, app, database, credential or service action was performed by the reviewer. Continue monitoring for an actual stable fix and repair evidence.
