# Local qualification results

## 22 December first-client priority

The source includes the guarded hospitality POS online updater and local service upgrade checks. The public feed was reachable, but its latest release lacked the signed desktop manifest. A controlled signed fixture passed the update, refusal, interruption and retry cases. A real signed online upgrade remains unproved. See [online qualification](online-update-qualification.md).

The isolated PostgreSQL qualification passed 5/5 in `db-populated-upgrade-0288-last.log`, including populated 0274 to 0288 upgrade, preserved records and operation IDs, interruption recovery, encrypted physical recovery and published briefing checks. The server upgrade policy and backup checks passed 33/33. Actual Windows service installation and recovery still require a disposable Windows host with elevation.

Modern, Legacy and Manager builds and the Main, renderer and service type checks passed. The approved manual and quick-start PDFs remain absent. The review candidates are unapproved and cannot satisfy the packaged-guide gate. The public database metadata is behind source migrations. No hosted changes were made. Full client acceptance, including a real signed upgrade and packaged trading on an adequately provisioned isolated host, remains open.

The sections below retain earlier qualification history. Later results supersede those counts where the same checks were rerun.

The current installer, 0289 upgrade, final UI and full Bar suite results are recorded in [first-client qualification](first-client-qualification.md). All 38 steps and 157 source IDs remain mapped, with 154 partial and 3 blocked. None of the three phase gates is certified.

The master plan remains open. The checkpoint and 157-row crosswalk record partial implementation and unverified acceptance conditions. All three phase gates remain open.

## Verified locally

- Modern and Legacy builds, main and renderer type checks, and Bar service type check passed. The latest Modern build is recorded in modern-build-network-final.log.
- Command Central tests passed 229/229. The new hosted-RPC boundary tests also passed with a fake transport.
- Local UI gate passed 12/12 using installed Chrome. Focused repeat and briefing tests passed 23/23.
- Disposable PostgreSQL B tests passed 24/24 and the encrypted physical recovery drill passed. The A run had a reporting-policy expectation failure; the corrected reporting scenario passed 7/7 on its own. See the database logs for the earlier run and cleanup limitations.
- The full Bar suite in bar-final-6.log reported 1,183 passed, 23 failed and 6 skipped. Failures concern guide PDFs and historical guide tooling or assets. The approved PDF pair is absent and no Python installation is available. The approved manifest has not been changed.

## Remaining work

The full source-card acceptance conditions remain unverified. In particular, Cloud Sync licence and recovery delivery, authorized sales-association aggregation and Sell integration, stock planning source adapters and draft workflows, persistent daily briefings and comparisons, and remaining Command Central local evidence workflows need implementation and tests. See checkpoint.md and source-crosswalk.csv for the mapped steps.

Guide generation requires the matching layout runtime and assets, followed by visual review and approval of the PDF pair. Packaged offline guide access, signed installer, actual peripherals, independent multi-device recovery and staged owner/licensing acceptance have no proof here. Signing, release, production actions and hosted deployment were outside the authorized scope. No deployed proof is claimed.
