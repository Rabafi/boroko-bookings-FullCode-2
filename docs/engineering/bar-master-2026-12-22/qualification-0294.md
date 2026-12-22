# 0294 source qualification

The source adds optional reconciled direct-product profit evidence, Stock Pro
keyset pagination, recovery-time validation, owner report date validation,
local support freshness checks and reconnect-aware desktop update checks.
The packaging preflight checks both client capability pins and the exact
staged file list. The master crosswalk still has 157 active cards, 38 steps
and three open phase gates.

## Verification

- `focused-0294.log` records 75 passing focused tests. Separate Command
  Central and recovery checks passed 9 and 13 tests respectively. Main,
  renderer, Legacy shared, preload, contracts and service typechecks passed.
- The original-master validator matched all 157 cards and 38 steps. Test
  inventory passed. These checks establish tracker integrity only.
- The 0292 lock correction and 0293/0294 migrations remain untested in
  PostgreSQL. Their focused database regressions are registered for the
  isolated gate. Product attribution remains unavailable for recipes,
  returns, missing costs and unreconciled rounding.
- The current stage failed fingerprint verification. See
  `stage-preflight-0294.log`. No 0294 installer has been built. The retained
  0291 diagnostic installer is unsigned and predates these changes.
- The real GitHub feed rejected the available release because it lacks a
  signed manifest. The controlled signed updater fixtures passed. A real
  signed upgrade remains unproved.
- The approved guide gate failed as recorded in `guide-contract-0293.log`.
  Fresh unapproved drafts passed structural checks with 16 manual pages and
  three quick-start pages. See `guide-source-draft-0294.json`. Visual review,
  refreshed screenshots, approval and packaged offline access remain open.

## Remaining first-client dependencies

Only C: was available. The isolated runner requires 4 GiB by default and
enforces a 3 GiB minimum. The latest observed free space was about 0.20 GiB.
The guarded database gates, replacement stage and installer cannot safely
run with that headroom. The exact duplicate screenshot cleanup is recorded
in `scratch-cleanup-20261222.json`.

The desktop installer does not itself upgrade the installed Main Server.
The guarded Windows server procedure requires an authorised administrator,
reconciled till queues, closed work and a verified restorable backup. The
source now explains that path. A protected elevated, resumable bridge from
the desktop remains unimplemented. See `server-upgrade-qualification.md`.
Installed Windows qualification, physical devices, staged Cloud Sync
receipts and independent acceptance remain open. No production data,
release, signing or deployment was changed.
