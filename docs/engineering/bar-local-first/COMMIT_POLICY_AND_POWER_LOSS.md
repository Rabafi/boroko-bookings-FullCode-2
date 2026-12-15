# Commit policy and what it guarantees after a power loss

Last reviewed: 2026-12-07. This document describes the configured behaviour in
source. It is not hardware qualification and does not claim that a particular
PC, disk or UPS survives power loss.

## What is configured

- `services/bar-local/packaging/windows/configure-postgres.ps1` writes the
  managed block with `fsync = on`, `full_page_writes = on`,
  `synchronous_commit = 'on'` and `wal_level = 'replica'`. It does **not** set
  `synchronous_standby_names`; a default install is therefore single-host.
- `services/bar-local/src/operations/replication.ts` verifies the durability
  policy before treating a standby as a durable replica. It requires
  `synchronous_commit = on`, and sets:
  - `FIRST 1 ("<standby instance>")` when exactly one standby is the target,
  - `ANY 1 (*)` when two standbys are available,
  - no `synchronous_standby_names` (single-host durability) when no standby is
    available.
  It re-reads the applied values and refuses to report success if PostgreSQL did
  not apply them.
- `services/bar-local/src/operations/failover.ts` refuses takeover when
  synchronous standby names are configured but no standby is caught up.
- `src/renderer/src/components/hospitality-pos/BarRecoveryPanel.tsx` displays the
  observed `synchronous_commit` and `synchronous_standby_names`, and states that
  they do not prove every transaction used synchronous acknowledgement.

## What each configuration actually guarantees

PostgreSQL `synchronous_commit = on` means a commit returns only after the
local WAL is flushed to durable storage on the primary; when synchronous
replication is in use, it also waits for the synchronous standby to confirm it
has flushed the WAL. It confirms WAL receipt, not replay.

| Observed policy | Commit acknowledgement | After a power loss |
|---|---|---|
| `on`, no synchronous standby named | Local WAL flush only | Committed transactions survive a primary crash if the disk honours flushes. Total host/storage loss loses everything not backed up elsewhere. No standby copy is implied. |
| `on`, `FIRST 1 ("standby")` | That exact standby must flush the WAL | An acknowledged commit is also in that standby's WAL. If the standby is down, commits block rather than silently weakening. Replay may still lag. Losing both hosts can lose recent commits. |
| `on`, `ANY 1 (*)` with two standbys | Any one standby must flush the WAL | One host loss is tolerated. Losing the primary and both standbys, or two standbys before any acknowledgement, can lose recent commits. |
| `off` | No per-commit standby acknowledgement | Recent commits can be lost on a crash. The Bar readiness/durability gate refuses this for financial commits. |

## What it does not guarantee

- Standby **replay** progress. A streaming standby can still be behind; a verified
  seed alone never warrants "Current". Replacement requires the final-WAL replay
  barrier and a verified replay target.
- Automatic failover. The standard service entrypoint injects no trusted
  old-host/storage fencer, so witness mode continues to fail closed.
- Honest disk caches or controller write caches. `fsync` is only as good as the
  hardware; qualify the actual host and use a UPS.
- A recovery cutoff after sudden power loss. Close/quit/service-stop cutoffs run
  only when the software is running; a power cut cannot enqueue one.
- Any cloud recovery point. Automatic cloud recovery remains disabled until the
  production provider set (signer root, lease, receiver, complete collector) is
  deployed and verified.

## Operator rules

1. Treat "Current" as a streaming/replay observation, not a promise about the
   next power cut.
2. Do not remove `synchronous_standby_names` to unblock trading during an outage;
   that silently downgrades durability. The fail-closed block is intentional.
3. Keep an independent encrypted backup and test an isolated restore. A standby
   is not a backup, and a backup is not a verified restore.
4. Read the observed policy in Local Recovery; configuration can be changed by
   an administrator or by PostgreSQL itself.
