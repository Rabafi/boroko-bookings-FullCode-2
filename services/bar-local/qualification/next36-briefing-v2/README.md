# Published briefing v2 candidate

These files are uninstalled and unqualified. Apply `accounting.sql` followed
by `publish.sql` only on the project's guarded synthetic PostgreSQL fixture.
`generate.mjs` reproduces the publication function from migration 0287.
`qualify.mjs` exercises source journals, a reversed expense, consent, permissions,
v1 retention, operation replay, immutable outbox data and mismatched evidence.
It has not been run against PostgreSQL yet.

The candidate locks the same authority counter as v1 and requires owner role,
settings and report access, accounting read access, the enabled accounting
add-on, Cloud Sync configuration and separate accounting consent for v2.
Expense coverage requires linked, scoped, committed document and reversal
postings. Profit requires scoped, balanced POS journals, matching sales
controls and paired cost/inventory entries. Product coverage additionally
requires the existing verified direct-sale and return evidence to reconcile.
Missing, unsupported, excessive or inconsistent data yields unavailable
coverage with null values and an empty product list where applicable.

The registry and operator consent workflow still accept v1 only. Integration
requires their reviewed changes, owner receiver support for v2, an authorized
hosted compatibility and authenticated readback test, and updated guides.
This candidate provides no hosted or installed-release qualification.
