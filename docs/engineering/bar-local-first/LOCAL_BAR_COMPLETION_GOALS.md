# Local Bar - remaining goals

Created 2026-12-09 from the full chat. One goal per remaining task, with the
evidence path so each can be closed on its own. Order is my recommended order.

| # | Goal | Status | Acceptance | Where |
|---|---|---|---|---|
| G1 | **Local PDF export path**, then use the shared Excel/PDF export across screens (Excel already exists for Expenses). | **Closed for the shared path** - Expenses has local Excel (`data:writeWorkbook`) and local PDF (existing `admin:exportPdf` print-to-PDF, no cloud). Other screens adopt the same two helpers as they are ported. | A local Bar screen produces a real PDF from local data, and no export calls the cloud. | `src/main/index.js` (`data:writeWorkbook`, `admin:exportPdf`), `HposExpenses.jsx` |
| G2 | **Expenses reversal (simple model):** replace the cloud workflow buttons in local mode with Reverse (reason + manager PIN) through `submitLocalExpenseVoid`; hide Submit/Approve/Post/Pay locally. | **Closed (source)** - list, record with account pickers, reversal with PIN, cloud workflow hidden locally. | Reverse posts a reversal journal and keeps the original; no cloud call in local mode. | `HposExpenses.jsx`, `hposExpenseApi.js` |
| G3 | **Reports screen to local.** Map each report key to a verified local query; hide what has no local source. | **Closed** - sales history + exports local; slow-mover card reads `stock.list` + `reports.slow_movers` (migration 0204 applied on the Bar, 190/190); voids are My Sales, already local. | Each shown report reads the Bar database; failures are explicit, not empty. | `HposReports.jsx`, `0204_slow_movers_report.sql` |
| G4 | **Staff advanced actions** (edit, status, PIN reset) for owner and managers, using the local staff adapter. | **Closed (source)** - list, create, edit (capabilities preserved), PIN reset and status change with an approver PIN prompt. | Owner/manager can edit and suspend staff locally with a PIN; no cloud IPC. | `Staff.jsx`, `hposStaffLocalApi.js` |
| G5 | **Returning main PC:** re-enroll the old server as a backup/standby, with an explicit option to reinstate it as main. | **Closed (source)** - the admin failover route returns committed state, the bridge exposes it, and Local Recovery shows "this computer has been superseded" with rejoin (standby enrollment) and reinstate (owner-acknowledged promotion) guidance. | The old PC shows "superseded", can rejoin as standby, and cannot write at the old epoch. | `BarRecoveryPanel.tsx`, `replication.ts`, `admin.ts` |
| G6 | **Licence delivery end to end:** Command Central assignment -> `sync_entitlement_grant` -> Bar refresh -> activated. | Built in source; migration + receiver deployed; Bar trust key installed. | A Bar gets its assigned add-ons from `Refresh licence from account` with no file import. | `bar-recovery-v1`, `/v1/admin/entitlement/refresh`, Settings |
| G7 | **Deploy the latest service payload** to the Bar PC (includes migration 0203 trial add-ons and all routes added since the last install). | Open - needs the elevated install. | `--verify-only` passes and every new route answers AUTH_REQUIRED, not ROUTE_NOT_FOUND. | `install-server.ps1` |
| G8 | **Root key custody:** keep one offline copy (password manager/USB), then delete the copy on this PC. | **Closed** - the offline copy is with the owner; the signing key is in Supabase secrets; the private key file was deleted from this PC (public key kept). | No key copy remains on the Bar PC. | `Tsa Bonno Recovery Root` |
| G9 | **Full end-to-end test** on the Bar PC (sale, Team, close, cash-up, restore, exports). | Deferred by the owner to later. | Every Bar flow passes on the installed build. | test Bar |
| G10 | **Bartender's own till session** (not the admin account): a staff PIN activates a real local operator session for selling/tabs/voids/cash-up, while the signed-in owner session remains only for administration, with lock on inactivity and deactivation on outlet change. | **Implemented in source** - `client.js` operator overlay (`activateOperator`/`deactivateOperator`), `barLocal:activateTillOperator`/`deactivateTillOperator`, `HposTerminal` local operator flow, separate Approver PIN fields in Staff. Not acceptance-tested. | A bartender sells under their own staff identity (sales, tabs, voids, cash-ups attributed to them), the admin session is unchanged, and the till locks after inactivity. | `client.js`, `HposTerminal.jsx`, `Staff.jsx` |

## Already closed in this chat

- Saved-Bar sign-in routing (no setup loop).
- Add-on screens hidden during trial / delayed 30 s -> fixed.
- Product save (`payload.packs`), sale payment (`getOperation`), Team board local.
- Bartender PIN operator flow restored in local mode.
- Trial/licence/lock, My Sales, Customers, My Shift, My Cash-up, Expenses list + record.
- WAL archiving repaired; checkpoint signature bug fixed.
- Kitchen/Reservations separated as Restaurant-cloud-only.
- Supabase receiver, escrow, grant delivery schema deployed and verified.
