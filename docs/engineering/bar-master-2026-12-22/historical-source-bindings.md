# Historical source bindings

The v5 PDF verifier and v11 product binding verifier describe older source states. Their PDFs, source pins, event bindings, approval hashes, and negative fixtures remain unchanged.

The v5 helper runs the frozen verifier against current source first. It allows only the two reviewed differences, then replays those source reads against exact historical source snapshots. Local purchasing now accepts quantities per line, while cloud purchasing confirms the order by location. Cash-up proof uses a 600 KB local limit and an 8 MB cloud limit, with a View action in both modes. The current source and local draft guidance have separate focused checks. Snapshot identities and provenance are in `tests/fixtures/bar-guide-v5-source`.

The v11 helper runs the original validation against current source and requires the source-drift guard to reject it. It checks the current source against reviewed SHA-256 pins after normalizing line endings, verifies the historical source bytes, then runs the frozen verifier with those two historical source identities. The full original binding checks and all nine negative cases still execute. The historical stock source uses CRLF to match its original pin. The manifest records the original Git blob and checkout form in `tests/fixtures/bar-guide-product-source`.

Current product behavior is exercised by the rendered product tests in `tests/bar-guide-product-v11.test.mjs`. Current stock coverage includes the stock, scope, offline and movement tests in the Bar suite. These checks do not certify every historical control or establish live database authorization. A further source change requires review of the current pins.
