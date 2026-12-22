# Historical guide evidence recovery

The missing historical candidate trees were excluded from the working tree by `.git/info/exclude`. On 22 December, missing ignored files were recovered from Git commit `406bd947093ecdb36c94e8a0a14c2684b974f8ca` using their Git blob identities. Each blob was verified before an exclusive file creation. Existing files were preserved. The recovery included the v7, v8-review2, v9 and v10 trees, the v6 PDF pair, missing v11 draft assets and the historical layout bytecode. It restored 2,026 files and preserved 109 existing files.

The v9 PDF SHA-256s match `docs/audits/2026-10-09/bar-v10-progress/exact-v9-red.json`. Direct v9 red and v10 green PDF verification passed. `node --test tests/bar-guide-stock-v11.test.mjs` passed with the locally installed Python on PATH. These are historical candidate checks and do not approve the current guides.

The installed Python reports bytecode magic `cb0d0d0a`, while the recovered source-less layout engine requires `2b0e0d0a`. The historical rebuild checks require a matching interpreter or the original engine source. The existing behavior suite reports the incompatible checks as skipped. No matching interpreter was registered with the Windows Python launcher.

The approved manifest SHA-256s were absent from the 77 named historical guide PDF objects scanned across local Git refs. The canonical approved PDF pair remains unavailable. No manifest or approval state was changed. The December review candidate remains unapproved and requires the documented review and packaging gates.
