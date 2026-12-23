# Historical guide qualification and portability

## Result

The last completed full `test:bar` run (`test-bar-final-after-fixtures.json` and `.log`) ran 14 shards and 1,478 tests. It recorded 1,461 passes, five failures and 12 skips. Two failures each came from duplicate imports of the census and product-binding tests. The later focused census and product checks passed after their reviewed bindings were corrected. The remaining observed release failure is the approved guide manifest version. The final source also includes the newly registered slow-mover tests, so these counts do not describe a final full rerun.

The product package is 1.5.8 and the tracked approved guide manifest is 1.5.7. `tests/bar-guides-contract.test.mjs` rejects that mismatch before checking PDF existence and checksums. In this checkout `output/pdf` is absent and locally excluded. Packaged resource parity must be established from the actual installer or staged app separately. Updating the manifest version alone cannot establish guide approval. The current draft remains unapproved.

## Clean checkout

The historical guide tests rely on candidate trees under `docs/bar-manual/build/remediation-candidate-*` and `docs/audits/.../draft-v11-*` and `draft-v12-*`. Representative PDFs, scripts and CSVs from v2, v5, v6, v7, v8, v9, v10, v11 and v12 exist locally but are untracked and ignored by `.git/info/exclude`. Some tests import candidate scripts at module load, so a clean checkout without fixtures can fail before assertions run. Removing the local ignore rules cannot supply missing files.

The v2–v6 restoration copied 417 absent files, totaling 137,645,942 bytes, from exact Git blobs in commit `406bd947093ecdb36c94e8a0a14c2684b974f8ca`. That commit is reachable only from `refs/local-backups/full-snapshot-before-code-only-20261019` in this checkout. A normal branch push does not transfer it. The restoration provenance is in `historical-guide-fixture-provenance.json`. The 11 representative complete historical trees at that commit total approximately 1.25 GiB uncompressed, including renders and evidence outside the test requirements. This is an upper bound, not a required fixture size.

The reviewed source snapshots in `tests/fixtures/bar-guide-v5-source` and `tests/fixtures/bar-guide-product-source` are separately visible to Git and pinned with `-text` in `.gitattributes`. Their presence covers the reviewed source bindings, not the historical PDF, image, CSV and verifier dependencies. Focused tests passed in `test-bar-v5-mode-bindings.log` and `test-bar-slow-census-retest.log`. The product browser test passed in `test-bar-final-binding-retest.log`, although that combined run failed the subsequently corrected census check. `test-bar-product-historical-bindings.log` records the isolated 84-control and nine-negative proof.

## Qualification path

For portable offline historical tests, identify the exact transitive files needed by each test and its builders, verify their original hashes and data suitability, and distribute the approved subset as tracked fixtures or a tracked content-addressed bundle. A bundle needs a manifest and guarded extraction into a disposable test root. Verify it from a clean checkout without the local backup reference or ignored working files. Keep historical approval pins unchanged. The full fixture subset and its data review remain unqualified. Do not push the local backup ref or treat a source push as approval of customer guides.
