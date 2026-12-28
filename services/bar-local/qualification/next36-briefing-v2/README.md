# Published briefing v2 source and qualification

Migration 0298 contains the reviewed source from `accounting.sql` and
`publish.sql`. The latter is generated from migration 0287. Run
`node services/bar-local/qualification/next36-briefing-v2/generate.mjs --check`
to verify the source hashes and generated migration. The generator never
overwrites an existing migration. Future installed changes require a new
forward migration.

The guarded `db-published-briefing-accounting.test.mjs` exercises the installed
chain, source journals, a reversed expense, consent, permissions, v1 retention,
operation replay, immutable outbox data, receiver/phone parity and mismatched
evidence. The PostgreSQL qualification has not yet run for 0298.

The command locks the same authority counter as v1 and requires owner role,
settings and report access, accounting read access, the enabled accounting
add-on, Cloud Sync configuration and separate accounting consent for v2.
Expense coverage requires linked, scoped, committed document and reversal
postings. Profit requires scoped, balanced POS journals, matching sales
controls and paired cost/inventory entries. Product coverage additionally
requires the existing verified direct-sale and return evidence to reconcile.
Missing, unsupported, excessive or inconsistent data yields unavailable
coverage with null values and an empty product list where applicable.

Registry and operator consent integration are required before v2 can be used.
Staged hosted compatibility, authenticated readback and updated guides remain
necessary before claiming delivery qualification.
