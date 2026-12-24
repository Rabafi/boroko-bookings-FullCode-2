# NEXT-36 return attribution qualification

The deployable SQL is `db/migrations/0295_posted_direct_return_product_profit_evidence.sql`.
It adds read-only, narrowly scoped evidence for direct tracked returns and voids.
The normal migration chain installs it. The query still requires accounting read
and reports permission for enrichment, and leaves incomplete evidence unattributed.
No financial, inventory or operation records are rewritten.

Run only on an approved development host with sufficient space:

```text
node services/bar-local/scripts/run-isolated-db.mjs --qualification-next36-returns
```

The guarded runner creates a new loopback-only nonce-named PostgreSQL cluster,
requires 4 GiB free by default, verifies identity and stops it. The fixture runs
the normal migrations and checks direct sale, partial return, remaining void,
permission denial, wrong outlet and broken lot linkage. Logs and identity are
retained, successful data is retired and failed data is preserved.

`qualification-summary.json` records the earlier scratch-only pass and its
limits. The integrated migration-chain run is separate evidence. Multiple lots,
repeated partial returns, fractional/discount rounding, waste, recipes,
post-close and historical ambiguity remain unqualified. This is local source
proof only. No packaged, installed or deployed qualification is implied.
