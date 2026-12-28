# NEXT14/E owner briefing projection

The local owner receiver now accepts a version 2 briefing only when the
accounting coverage is explicit and its amounts reconcile. It returns only the
allowlisted summary and product fields. Uncovered amounts remain null.
Version 1 sales-only publications remain supported.

The focused source-level projection and phone-parser tests passed 5/5 using
Node type stripping. The changed TypeScript file also passed a strict
no-emit check. The service test runner discovers the existing projection test.

Migration 0287 publishes version 1. Forward migration 0298 adds an explicit
accounting-consent path using linked posted evidence, while retaining version 1.
Its generated SQL passed the non-mutating source and checksum lineage check.
The registry and operator consent controls are integrated. The guarded
PostgreSQL test has not run. Staged privacy, delivery and authenticated readback
remain necessary before claiming accounting parity. No data has been sent by this change.
