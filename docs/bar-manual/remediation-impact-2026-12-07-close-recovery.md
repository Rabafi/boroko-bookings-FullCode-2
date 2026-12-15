# Bar manual impact - operator close recovery (2026-12-07)

```text
Bar manual impact:
- Required
- Affected tasks or sections: closing the Bar till app (desktop quit). A short informational dialog now appears on close describing whether the encrypted recovery point for this Bar was verified.
- Screenshots affected: a new close dialog ("Recovery verified" / "Recovery pending").
- Quick-start affected: Possibly. Guidance: you can always close safely; if recovery is not verified, the close is saved by the local Bar service and continues without reopening the app, and the dialog names what is still needed.
- Verification performed: source trace of the desktop quit path (pending-operation fence, desktop recovery flow) and `npm.cmd run build:hospitality-pos`.
- Reason if no update is required: n/a
```

## What the operator sees on close

- The desktop quit is treated separately from a Windows service stop. On a normal close, after the existing unresolved-operation check passes, the app binds the close to the current local cutoff (the observed WAL watermark and the last known commit sequence), resumes any earlier pending recovery request with its original ID, and waits a single bounded window (15 seconds) for the private receiver to acknowledge coverage through this close's cutoff.
- If the receiver acknowledged coverage through this close's cutoff, the dialog says **"Encrypted recovery verified through <date/time>."**
- If an earlier pending recovery point is acknowledged but predates this close, or the upload is still pending, unavailable (for example the receiver/signer/collector is not provisioned), or the window timed out, the dialog says **"Cloud recovery is not verified for this close."**, lists what is still needed, shows the saved request ID and the bound commit sequence, and states that the saved work stays on disk and recovery resumes later.
- Closing is always safe. The dialog never blocks the operator and never claims protection that was not acknowledged for this cutoff.
- An update install or business switch closes without the recovery window.

## Known contract gap (documented, not changed)

- The private receiver acknowledgement reports the covered WAL cutoff time (`recoverable_at`) and coverage/chain flags, but not the covered commit sequence. Exact commit-sequence coverage therefore cannot be proven from the current service contract; the close is bound by the WAL cutoff time. Adding a `covered_commit_sequence` field to the acknowledgement/manifest is the exact missing contract needed for exact commit binding. The close dialog states this, and no protection is claimed when the acknowledgement cannot prove coverage.

## Not changed

- The Windows service stop keeps its own separate `service_shutdown` cutoff and bounded attempt.
- No receiver, signer, collector, lease or hosted component was provisioned; no migration was applied.

## 2026-12-07 follow-up - exact commit binding in source

- The receiver contract in source (`supabase/functions/bar-recovery-v1/index.ts`) now validates the signed manifest `cutoff` and echoes `cutoff_id`, `covered_commit_sequence` and `covered_wal_flush_lsn` in every acknowledgement; the private-disaster-recovery migration checks the stored receipt against the manifest cutoff.
- The desktop close now requires the acknowledged commit sequence to cover this close's saved sequence before it reports **"Encrypted recovery verified"**. An acknowledgement that covers only the WAL time of an older upload is reported as not covering this close.
- The previously documented contract gap is closed **in source, not deployed**. Approved manual/quick-start text, the screenshot and installed acceptance remain deferred; no receiver was deployed and no migration was applied.

## 2026-12-08 follow-up - exact close cutoff is owned by the local service

- The close dialog now shows **"Recovery pending."** when exact proof is incomplete (instead of the earlier "Cloud recovery is not verified for this close" wording). It states that closing is safe, that the close is saved in the local Bar service, and that recovery continues without reopening the app.
- If the close cutoff cannot be saved, the dialog says the recovery request could not be saved and asks the operator to retry the close. Nothing is claimed as protected.
- **"Encrypted recovery verified through <date/time>."** is shown only when the private receiver acknowledged the exact saved cutoff's commit sequence and WAL position.
- Manual update required for the close dialog wording; the screenshot and installed acceptance remain deferred.

## Deferred before release

- Approved manual and quick-start text for the close dialog.
- A screenshot of the close dialog.
- Installed acceptance against a deployed receiver and provisioned signer.
- Packaged offline-guide verification for `hospitality-pos`.