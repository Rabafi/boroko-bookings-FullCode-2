# Bar manual impact - Area 5 encrypted cloud recovery (2026-12-07)

```text
Bar manual impact:
- Required (owner-facing Local Recovery guidance) - content update deferred
- Affected tasks or sections: Manage -> System Health -> Local Recovery (cloud recovery status, "Still needed" list, sign-in/link/upload); Welcome -> Restore an existing Bar (verified account, Bar and restore-point selection, isolate/import).
- Screenshots affected: Local Recovery cloud section ("Still needed" list now names the private receiver deployment and the source-only migration 0200 cutoff outbox); the restore wizard step screens.
- Quick-start affected: Possibly. Guidance states cloud protection starts only after a server-confirmed, read-back-verified first backup, local trading is independent, and the replacement flow never promotes a Bar from a listed point alone.
- Verification performed: source trace of the manifest/coverage contract, scheduler transfer/upload/read-back, close/shutdown cutoff outbox (migration 0200), recovery UI states and the restore wizard, plus the Bar Local service build.
- Reason if no update is required: n/a
```

## What the owner can do today

- Open Manage → System Health → Local Recovery, sign in to a verified recovery account, link it to this exact Bar, and (when the service reports `upload_available`) upload an encrypted recovery point.
- See truthful states only: `not_configured`/"Not configured", "Not protected", "Out of date" (stale), and "Protected" only after an acknowledged, read-back-verified backup.
- On a blank replacement PC, open **Restore an existing Bar**, sign in, choose a Bar and a verified restore point for that owner and epoch, unlock the separate recovery key, and hand the package into the isolated import flow.

## What remains deferred (and is shown as unavailable)

- Automatic cloud recovery stays `not_configured` in the standard service entrypoint. The owner sees the specific "Still needed" dependencies: trusted private receiver origin/key and deployed Edge receiver, independently provisioned issuer root, machine-protected per-Bar signer, exclusive primary lease, complete base/WAL collector, per-till/pending-operation coverage, authenticated acknowledgement/read-back, and the source-only migrations 0197/0198/0200.
- External (non-PostgreSQL) required files are refused until a supported mapping exists; a missing registered till, broken WAL chain, or unknown coverage keeps the Bar "Not protected".
- Promotion, old-host fencing and till reconnection remain outside this flow.

## Deferred before release

- Approved manual/quick-start text for the cloud recovery states and the replacement flow.
- Updated screenshots of the Local Recovery cloud section and the restore wizard.
- Installed acceptance against a deployed receiver and provisioned signer/issuer root.
- Packaged offline-guide verification for `hospitality-pos`.