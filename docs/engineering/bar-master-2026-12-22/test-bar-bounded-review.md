# Bounded Bar regression review

The full `test:bar` command ran all 211 files in 14 sequential shards with four
Node workers per shard. The log and machine summary are in
`test-bar-bounded-full.log` and `test-bar-bounded-full.json`. The gate completed
with exit 1, 1,462 tests, 1,436 passed, 14 failed and 12 skipped. Some guide
tests are imported by the combined guide suite and also run independently.
The run preceded the final test binding corrections described below.

The nonhistorical subset completed with 1,337 passed, 9 skipped and no failures
using installed Chrome through `LUNA_CHROMIUM_EXECUTABLE_PATH`. Its log and
summary are in `test-bar-nonhistorical-review.log` and `.json`. The full gate
remains failed until the outstanding guide evidence is qualified.

## Failure disposition

- The v2 and v5/v6 guide checks lack the exact historical PDF or candidate
  directories. The v7 checks lack the v6 candidate content register. The
  historical hashes and approval expectations remain unchanged.
- The retained Sell draft check lacks its expected manual PDF. The product
  checks require renewed source binding review for `HposProductWizard.jsx` and
  `HposStock.jsx`, whose current hashes differ from the frozen raw census.
- The action census reports six newly reachable files outside its reviewed
  discovery baseline. Their controls and event effects require a new census
  review. The old baseline was preserved.
- The release-guide test requires the approved PDF pair in `output/pdf` and a
  manifest matching the application version. The available manifest is 1.5.7
  and the application is 1.5.8. A candidate does not establish approval.
- The historical Till listener bindings were updated after reviewing the two
  changed effects and testing scanner and shortcut behavior. See
  `terminal-keyboard-listener-review.md`.
- RS12 now delegates to the Cloud Sync licence worker. Its test verifies the
  direct-route guard and the worker's policy denial before session refresh.
  The fixed IPC allowlist test includes the two existing licence enrollment
  handlers. The focused rerun of these tests and the listener checks passed
  31/31 in `test-bar-followup-bindings.log`.

No historical PDFs, approval hashes or frozen source evidence were substituted.
The focused hosted and local AP supplier checks passed in
`test-ap-supplier-hosted.log` and `test-ap-supplier-local.log`.
