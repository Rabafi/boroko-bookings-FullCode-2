# Local Bar - cloud-only features, simplified

Last reviewed: 2026-12-08. Your rule: in a local Bar, no screen should depend on the
cloud business workspace. This is the short review list.

## Fixed so far

- Product save (`payload.packs` rejected).
- Take payment (`getOperation` not-found treated as a crash).
- Team shift board (cloud-only reads; failures shown as "No active shifts").
- Add-on screens hidden during the trial (missing commercial status).
- Add-on pages delayed ~30 s (blocking licence read; now cached for instant render).
- Staff screen: staff list and **Add Staff** now use the local database.
- System Health tabs stuck on Local recovery.
- Till recovery checkpoint signatures rejected every minute (base64 length bug).

## Still cloud-only - needs a decision

| Where | What still calls the cloud | Plain meaning |
|---|---|---|
| Staff screen (Manage) | Edit staff, reset password, invite, delete, access audit | Only adding and listing staff works locally |
| Bar control board | Alerts (active, history, acknowledge, resolve) | Checklists and incidents can move to local; alerts have no local contract yet |
| Settings - Subscription | Local grant status read fails | Investigating; needs the service log after the latest install |
| Till - My Shift / My Cash-up | Some inventory, outlet and user reads | Parts still read the cloud |
| System Health | Admin, app, mesh, receipts, reports, sync, users reads | Status panels partly cloud |
| Shell chrome (Layout) | Admin, requests, sync reads | Badges and background status |
| Open Tabs | Mesh reads | LAN/mesh status |
| Expenses | Data/expenses reads | Export-related |
| Customers, Floor, Kitchen, Reservations, Reports, Setup Readiness | Individual `pos.*` calls | Each needs a per-call check; some are already adapted |

## What this does and does not mean

- Trading itself is local: sales, stock, cash-up and close run on the Bar database.
- These gaps are administration and status screens, not the till's core money path.
- "pos.*" in the list is a candidate, not automatically broken: several screens
  already route through the local till adapter. Each call must be checked.

## Next steps, in order

1. Finish the Staff screen (edit, status, PIN reset, audit).
2. Move the control board's checklists/incidents to local; decide what alerts become.
3. Fix the Subscription grant-status read.
4. Sweep `pos.*` call by call, screen by screen, recording each as wired, hidden or
   intentionally local-unavailable.
