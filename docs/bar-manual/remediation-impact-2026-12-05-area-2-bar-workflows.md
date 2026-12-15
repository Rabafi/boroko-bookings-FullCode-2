# Bar manual impact - existing local Bar workflows (2026-12-05, Area 2)

```text
Bar manual impact:
- Required
- Affected tasks or sections: Manage access PIN; Products/Stock/Sell product entry and empty-catalogue guidance; Local Recovery backup listing; System Health recovery/backup status messages; Data & backups wording.
- Screenshots affected: Manage PIN dialog error/notice states, System Health recovery and backup cards, Local Recovery "Local database backup packages", Products/Sell verified-empty states.
- Quick-start affected: Possibly. Operators are told to update the local Bar app and service together when a route is unsupported, and that backup/recovery remains usable before the first product is added.
- Verification performed: source review of Manage PIN (HposLayout/HposManageHub), product/stock/till local-authority selection, Settings business profile and add-on grant contracts, catalogue workbook import/export, and Local Recovery backup listing; `npm.cmd run build:hospitality-pos` passed after the change (main 4,693.48 kB; preload 111.59 kB; renderer 35.06s).
- Reason if no update is required: n/a
```

## What changed for the customer

- **Manage PIN uses the local service whenever the window is in local Bar mode.** The PIN prompt, its preload bridge and the local `POST /v1/manager-pin/verify` route already existed. The screen that chose between the local and cloud PIN check now uses the same committed-authority signal as the Manage hub, header and Products/Stock screens. A local Bar can no longer send its PIN to the cloud `pos:verifyManagerPin` route while the user projection catches up.
- **A rejected or unsupported local PIN request is not reported as a wrong PIN.** A missing bridge method shows an actionable "this app build cannot check the manager PIN yet" message, and an older installed service shows "update or repair the existing service... your PIN has not been verified". Only a genuine PIN refusal is reported as an invalid PIN.
- **Products, opening stock and Sell use one local-mode signal.** The product wizard, Till, Products and Stock screens now all decide "local Bar" from the committed `authority_mode === 'bar_local'` (or the legacy `user.localAuthority` flag). A lagging projection can no longer route a local Bar product save, menu read or Sell read to cloud IPC.
- **Verified-empty catalogue guidance is preserved.** A verified empty local catalogue shows first-product guidance in Products, Sell, Setup Readiness and System Health; a failed, partial or mismatched read remains unavailable and is never treated as empty.
- **Backups are visible and truthful.** Local Recovery now lists the encrypted database backup packages returned by the existing local service. A verified empty list, an unavailable list and a failed backup are shown as distinct states.
- **Backup and recovery remain usable before trading is ready.** Creating an encrypted recovery base, verifying a point, copying a recovery set and exporting recovery keys are maintenance actions; they no longer require the catalogue to be trade-ready. The local service still enforces the backup capability, loopback, write authority and fencing, so a fenced or uncommissioned service still fails closed.
- **An older installed service is named as a compatibility problem.** System Health backup/recovery reads now show "update the local Bar app and service together, then refresh" when the installed service does not expose a route, instead of a raw route error.

## Defects fixed in this change

- `HposLayout.jsx` Manage PIN gate selected the local API from `user.localAuthority` only, while the rest of the local Bar shell used `settings.authority_mode === 'bar_local'` as well. aligned.
- `HposProductWizard.jsx` and `HposTerminal.jsx` selected local mode from `user.localAuthority` only; `HposMenu.jsx` and `HposStock.jsx` used only `settings.authority_mode`. All four now use the same committed signal.
- `HposSystemHealth.jsx` `safeErrorMessage` and local-mode detection did not map a missing local-service route to a compatibility message and used a narrower local signal.
- `BarRecoveryPanel.tsx` fetched the encrypted backup package list but never rendered it, and referenced a "Local database backup" section that did not exist.
- `src/main/bar-local/client.js` backup/recovery mutations were blocked by the client-side trading-readiness gate even though the UI states recovery is independent of trading.

## Not changed

- Cloud Restaurant routing, sign-in, business chooser, setup readiness, Main Server commissioning and auth/session code (owned by Area 1).
- Local service upgrades, restarts, migrations, installer packaging and customer data.
- The separate `.blb` backup create/verify IPC (`barLocal:adminRunBackup`, `barLocal:adminVerifyBackup`) remains implemented in the main process but is not exposed in the preload bridge; recovery-base creation and isolated drills remain the reachable encrypted backup/verification path.

## Deferred before release

- Approved manual and quick-start text for the service-compatibility and backup-listing wording.
- Updated screenshots of the Manage PIN, System Health and Local Recovery states.
- Installed-app acceptance against a current and an older saved local Bar service.
- Packaged offline-guide verification for `hospitality-pos`.