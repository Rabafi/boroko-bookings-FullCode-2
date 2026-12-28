# Synthetic Bar test fixture retirement

Two completed failed isolated service-test runs were reviewed and retired using
`services/bar-local/scripts/retire-dec24-isolated-fixture.mjs`. The script
first verified pinned evidence hashes, exact data-tree fingerprints, synthetic
database identity, successful stop results, absence of a postmaster PID and
the pinned PostgreSQL control binary's stopped status. It repeated these checks
before each removal. Only the two `pg-data` directories were retired.
Run logs, identity, results, and retirement receipts remain in the original
ignored test-output directories.

| Run | Data tree SHA-256 | Free bytes before | Free bytes after |
| --- | --- | ---: | ---: |
| 2026-12-24T04-35-14-956Z-c74eac35 | `8d9f0498ecea45ac058637f39420077ec8eae5493c54970b21ecbeeb654551d7` | 2,985,971,712 | 3,152,965,632 |
| 2026-12-24T04-49-42-606Z-7379b6f0 | `ce25468682afab6a12cbee5a9160d7e15a45b2dc1f5cba0f49e95e877445e123` | 3,144,658,944 | 3,281,506,304 |

The guarded verification and both retirement commands exited successfully.
Free-space readings can vary with other running jobs. No current test cluster,
customer profile, backup, installer or evidence was removed.
