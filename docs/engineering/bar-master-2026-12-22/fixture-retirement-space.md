# Historical synthetic fixture retirement

The guarded project command verified the exact stopped failed A fixture
`2026-12-22T16-08-27-302Z-044c759f`, its target identity, all eleven evidence
files, the PostgreSQL control executable and the full data-tree fingerprint.
It confirmed the cluster was stopped before retiring only `pg-data`.
The run logs, identity, failure results and retirement receipt remain retained.

The observed C: free space was 3,480,264,704 bytes before and 4,699,295,744
bytes after execution, an increase of 1,219,031,040 bytes. Concurrent disk
activity may affect the observed difference. No other database or installer
was retired. The successful focused rerun is recorded separately.
