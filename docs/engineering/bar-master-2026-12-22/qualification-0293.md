# 0293 local qualification

The source adds bounded Stock Pro replenishment pagination, reconnect checks
for authorized online updates, and a packaging check for both clients'
capabilities pins. The evidence validator compares the tracker with the
original master. All 38 steps and 157 active cards remain accounted for. The
three phase gates remain open.

## Observed results

- Focused build compatibility, fingerprint, updater transport, Modern client
  and stock planning tests passed 53/53. The tracker validator passed 4/4 and
  matched the original master’s 157 cards and 38 steps. Test inventory passed.
- Main, renderer, Legacy shared, preload, Bar contracts and local service
  typechecks passed. The service typecheck rebuilt the local contracts.
- The combined focused run passed 62/62, including calendar validation for
  owner reports and browser fixture lifecycle checks. See `focused-0293.log`.
  The rendered browser test itself remains unverified after the timeout fix.
- The actual authorized read-only hospitality POS GitHub feed check returned
  `UPDATE_MANIFEST_REQUIRED`. The published release has no signed update
  manifest. Controlled signed fixture tests passed, including rejection,
  interruption and reconnect. A real signed online upgrade remains unproved.
- The current staged server failed `--verify-only` because its source
  fingerprint is stale. See `stage-preflight-0293.log`. No new installer was
  built or installed. The latest retained diagnostic remains the unsigned 0291
  Windows x64 1.5.8 installer documented in `qualification-0291.md`.
- `npm run test:bar-guides` reported 10 passed, 1 failed and 1 skipped. The
  approved manual is missing from `output/pdf`; its manifest covers 1.5.7,
  while the application is 1.5.8. Candidate drafts remain unapproved. See
  `guide-contract-0293.log`. No guide approval or manifest change was made.
- The new 0293 database regression and corrected 0292 lock regression have
  not run. The A, B and physical gates, clean install and populated installed
  upgrade remain unqualified. No database was initialized for this follow-up.

## Storage and recovery

`scratch-cleanup-20261222.json` records 104 inactive duplicate generated
screenshots removed after exact SHA-256 comparison with retained tracked
copies. The removed file bytes total 32,854,196. Original paths and hashes
are retained in the report for restoration. Free space rose from 195,227,648
to 228,265,984 bytes at the end of that batch. Databases, profiles,
credentials, installers and recovery archives were preserved.

The isolated runner reserves 4 GiB by default and enforces a 3 GiB hard
minimum. Available space remained below 0.22 GiB during this pass. A full
qualification and replacement stage and installer require additional free
space. The only ready volume was C:. No safeguards were lowered.

## Manual and release impact

Required review covers reconnect and recovery guidance and Stock Pro planning
for larger catalogues. The existing controls remain unchanged. Approved guide
review, screenshots and packaged offline guide checks remain open. Signed
release artifacts, installed Windows service qualification, physical devices,
and staged Cloud Sync receipts still require their respective environments.
No production migration, signing, release, deployment or customer action was
performed.
