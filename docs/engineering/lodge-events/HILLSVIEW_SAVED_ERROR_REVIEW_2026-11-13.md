# Hillsview saved error counts — 13 November 2026

Read-only review of the Hillsview local `critical-errors.json` at 2026-11-12 22:41:50 UTC (13 November 00:41:50 Botswana time):

| Saved message | Count |
| --- | ---: |
| Reconciliation: Access denied for this lodge | 47 |
| Reconciliation: fetch failed | 10 |
| Validation report: fetch failed | 1 |
| Validation runs: fetch failed | 1 |
| Validation report: statement timeout | 1 |
| **Total** | **60** |

These are five distinct scope/message combinations, not sixty distinct defects. All sixty records have `level: warn`; none has `level: error`. The current UI nevertheless classifies all sixty as critical because `SystemHealthPanel.isImportantIssueCritical` treats any scope containing `financial` as critical, regardless of warning severity. This does not establish that financial integrity is healthy; it establishes that the presentation conflates warning severity with financial scope.

The floating banner requests only the newest three records (`App.jsx`); System Health requests only eight (`SystemHealthPanel.jsx`). Their displayed counts are subset lengths, not the full history count. Both persist after recovery. The local logger suppresses identical fingerprints for ten minutes, then permits a new record. Device-health publication calls reconciliation; background heartbeat checks run every five minutes and health snapshots can call it too. Repeated checks can therefore keep adding records for the same unresolved access failure.

Production read-only RPC inspection confirms `get_financial_reconciliation_v1(uuid)` is callable by the desktop transport role and enforces a valid lodge session plus finance/manager/admin/super-admin role. The exact warning is raised by `app_require_lodge_role` when lodge access cannot be established. It means the reconciliation could not be authorized, not that this check found a ledger mismatch. Do not bypass authorization or infer a zero mismatch count when this read fails.

Recommended follow-up: respect actual severity; expose total, unique incidents and occurrence counts consistently; group repeat failures into an incident with first/last seen; distinguish active recovery state from saved history; suspend protected background checks when session authority is unavailable and resume after validation. Preserve historical evidence. No history was cleared and no error-classification product changes were made by this review.
