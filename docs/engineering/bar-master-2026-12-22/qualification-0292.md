# 0292 local follow-up qualification

The follow-up adds saved count-selection evidence, read-only gross sale-movement review, active-account expense comparisons and accurate local service-version guidance. The 38-step, 157-ID tracker remains at 154 partial and three blocked. All three phase gates remain open.

## Verification

- The earlier focused PostgreSQL test passed before a review found that its background ranking held the global sequence row lock. The migration now reads the sequence in the ranking statement's MVCC snapshot. A lock-contention regression was added. The corrected migration and regression still require an isolated PostgreSQL run.
- The superseded full database gate was stopped. The test runner's stop command timed out, then the exact disposable cluster was independently confirmed shut down and its complete data archived with a verified checksum. No application database was touched.
- Focused stock projection and rendered HposStock tests passed 4/4. Modern and Legacy client tests passed with the updated migration pin. Main, preload, renderer, Legacy shared, contract and service typechecks passed before the final wording-only UI change.
- A full Bar run and an initial UI run were interrupted under heavy concurrent load. The subsequent standalone UI gate passed 28/28. The full Bar retry was stopped as free disk space approached exhaustion. It does not establish a passing gate.
- Unapproved source drafts were generated and checked with Python tests. See `guide-source-draft-0292.json`. The manual requires editorial review and the quick-start needs pagination review. Approved PDFs and the manifest remain unchanged.

## Remaining dependencies

The isolated database runner requires at least 3 GiB free on its volume. The volume fell below that floor during verification. The corrected SQL regression, full database gates and 0292 installer remain unproved. The verified 0291 unsigned installer remains the latest qualified diagnostic candidate. Installed and signed upgrades, approved guides, physical acceptance and staged Cloud Sync receipts remain open. No public release or hosted deployment was made.
