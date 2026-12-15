# Hourly incremental review — 13 November 2026, 21:28 Africa/Gaborone

Luna remains active in turn `01a1d658-b295-7ce0-b574-06791c3cce29`. Latest retained compact cursor: `0542f61c-88f6-4bde-9b26-ccb2088a18ef:4`. No completion/handoff or actual installed-upgrade result is established.

## Closed at the binding boundary: reserved PowerShell parameter

The prepared `.tmp/bar-local-maintenance/upgrade-saved-install.ps1:54` now declares `$hostName`, replacing the read-only `$Host` collision. Reviewed helper SHA-256: `98CC3766F3448DA0C16E75024327148501A73FE5FBBA86BD0849327D3CCAF7EC`.

Independently parsed the helper using Windows PowerShell, checked function parameters for read-only/constant automatic-variable collisions, extracted **only** `Invoke-Psql`, and invoked it with success/failure stub functions. Assertions checked the full argument sequence including host/port/user/database/query, expected successful return, and rejection of a nonzero stub exit. Result, exit 0:

```json
{"parameter_scan":"PASS","arguments":"PASS","success":"PASS","nonzero_rejected":true,"real_database_contacted":false}
```

The reserved-variable defect in the earlier 18:23 report is therefore **closed within the tested isolated function-binding scope**. This is not a backup, restore or service-upgrade acceptance pass. No real PostgreSQL program, SQL query, credential, service or customer database was used.

The first attempt to launch the author's read-only `preflight-binding-probe.ps1` through `-File` was rejected by this shell's execution policy before it ran. No persistent execution-policy setting was changed. The reviewer instead ran the explicit AST-extraction/stub assertions directly as an allowed command, without executing either complete maintenance script. This shell-policy result is not evidence that the service fix failed.

## Restore preparation changes inspected

The helper now reads `backupReport.backup.manifest_path` and `backupReport.backup.file_name`, matching the backup report structure instead of the earlier top-level manifest assumption. It invokes `verify-isolated-backup.mjs`, which calls the service's `runRestoreDrill` with a separate temporary PostgreSQL cluster, compares restored authority/epoch/business identity, requires all checks and confirmed cleanup, and returns only a concise result. Source shows distinct drill-directory checks before invocation and gating of the installer after restore success.

This supersedes the earlier prepared design that created only a temporary database on the saved cluster. The separate-cluster design avoids running restore security/role checks on the customer's live PostgreSQL roles. It remains **source inspection only** here: no fresh backup, restore result or installer log was present in the maintenance directory at the inspected checkpoint. The directory contains the helper, its stub probe and the isolated-restore wrapper. The author is still implementing; do not duplicate its live maintenance work.

The existing voucher closure and retained finance-record evidence remain valid at their recorded scopes. No unchanged browser/adapter/DB suites were rerun. Original workflow, add-on, installed Manage/catalogue and full A01–A32/64-feature/WP0–WP8 acceptance gaps remain open until separately verified.

## Boundaries

Only reviewer evidence was written. No product edit, backup/upgrade execution, customer/hosted DB access, credential entry/reset, app/service interruption, cleanup, commit/push or other-chat message occurred. Deferred PDFs/guides, hosted/Supabase activation and physical-PC/hardware tests remain pending by user direction. No manual update is required for this internal review; implementation manual impact remains the author's responsibility. Overall software completeness remains PARTIAL and customer readiness unestablished. Continue the existing hourly heartbeat with the retained cursor.

## User-requested remaining-work check

Latest retained cursor: `0542f61c-88f6-4bde-9b26-ccb2088a18ef:5`, same active turn. Luna reports a Windows PostgreSQL startup issue in the disposable restore environment and is fixing startup/shutdown safeguards before using the saved backup. This new runtime issue is an author report, not independently reproduced here. No backup/upgrade completion result was present. Do not describe the previously closed `$Host` binding defect as current.

Rechecked source: shared drawer close/delegated staff-PIN handover remain unavailable; Stock Pro combo/prep/variance, workforce/performance, Accounting setup and multi-outlet routes still have unavailable boundaries. Finance & Close still exposes only cash-ups, sales and expenses. GL remains read-only; AP credit notes/statement reconciliation/export, bank packets/allocation/exception/period/export work, statement close/reopen/cash flow/export and budget approval/template/export parity remain incomplete. Payroll restores a narrower local command subset while broader parity remains pending. Original Menu/Stock/Till are mounted; require installed end-to-end acceptance rather than describing them as still wholly replaced. Current report retains independent closure of voucher-page recovery/read failure and PowerShell binding. No redundant test batch was run for this status request.
