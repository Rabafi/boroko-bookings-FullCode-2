# NEXT-35 qualification

## Scope and current evidence

NEXT-35 covers W04 (actionable purchase suggestions) and W11 (replenishment, expiry and slow movers). The original acceptance conditions remain in the master plan at `#dec20-35`, `#next-w04` and `#next-w11`. Both cards remain partial.

Migration 0292 records the daily count selection evidence. Migration 0293 provides deterministic keyset pagination for replenishment inputs. Migration 0296 records versioned planned trading hours and exceptions. These are local source and isolated database contracts. A planned schedule cannot prove actual opening or a full day of saleable stock.

The local Stock Pro branch has a manual-target calculator, reviewed purchase suggestions, a stable daily count shortlist and movement review. The `stockObservationProjection.ts` reducer and the certified forecast helper have focused tests. They accept complete, scoped observations and preserve unknowns. The reducer cannot certify its own inputs. Neither the pure calculator nor the unregistered SQL candidate proves the mounted purchase workflow.

## Prospective observation candidate

`services/bar-local/qualification/next35-stock-observations/` contains a forward-only SQL candidate and a synthetic fixture. It is outside the installed migration chain and the query is not registered in the service. It captures immutable unit revisions, stock transitions and explicit boundary snapshots, checks lot and balance reconciliation and requires exact registered-till proof fields. It preserves identity history after deletion of an unused catalogue item and treats a missing stock balance as zero under the existing ledger contract. The fixture exercises unknowns, forged/incomplete proof fields, cross-scope access, immutable evidence and late postings. Synthetic proof fields do not verify signatures or actual opening intervals.

The stock fixture passed in disposable run `2026-12-23T08-51-53-349Z-ff0177ea`. The combined command exited 1 with 2 of 3 tests passing because the separate handshake fixture hit its login rate limit. The cluster stopped successfully. The preserved [combined log](next35-candidate-db.log) has SHA-256 `3e6505b639f3ed5b1f2e13141410b1e4687115c9bccc1c4ee86e9c2aef6df47e`. Candidate SQL SHA-256 is `0d6f2537b732905d429177c223dff83081fb3a8360148edca3d165909a2ba691`; fixture SHA-256 is `c0236ceb0b1f7e9c6440eb9e8a90966ba6c31e5fae5db88165f848b9f2aeed66`.

## Remaining acceptance work

1. Implement the trusted service collector for actual opening and closing, with independent proof that no intervals were omitted. Explicitly certify closed days or leave them unknown. Verify each paired till's signed journal tail and terminal operations before recording an attestation. Never accept client-provided trust flags.
2. Integrate the candidate only after isolated migration, concurrency, lock-order, load and recovery tests. Append a new migration without changing installed bytes. Convert raw lot and movement transitions using frozen units and outlet calendar boundaries, including expiry and quarantine. Reject ambiguous linkage, missing evidence and conflicting revisions.
3. Register a bounded authorized read and test scope, current rights, mixed or stale pages, restart, more than 500 products and large-catalogue query plans. Verify real day coverage, true zero demand, stockout censoring, overnight trading and expiry. No historical observations may be inferred from schedules or sales.
4. Connect the certified forecast and manager-reviewed draft workflow to the mounted Bar route. Confirm supplier lead time, units, remaining inbound and current quotes. Exercise target 36, usable 8, inbound 12 and packs of 12, then the partial receipt and late balance. Recheck revisions at draft and approval, handle concurrent creation and lost replies with the original operation ID, and preserve manual targets.
5. Complete independent count-job and supplier approval acceptance. Verify blind data contains no expected stock, count work is not duplicated after restart, and only reviewed orders are created. Keep missing costs separate from genuine zero and retain stable selections across supplier changes. Verify expiry and slow-mover claims against comparable complete periods.

No production or customer database has been used for this qualification. Local test results do not establish packaged, staged or deployed behavior.

## 24 December qualification boundary

The uninstalled authority candidate in
`services/bar-local/qualification/next35-observation-authority/` adds a private
raw evidence reader and explicit interval proposal. Its SQL and fixture need
a fresh guarded PostgreSQL run. No service grant or installed migration is
registered. The earlier successful NEXT-35 run covers the prior candidate only.
The actual stock mutation lock protocol, live signed till-tail verification,
attestation writer, bounded public read and reviewed purchase draft remain open.

The [guarded authority candidate](next35-observation-authority-tests-20261224.log)
passed 1/1 after bootstrap against a new identity-checked disposable cluster.
[Shutdown](next35-observation-authority-stop-20261224.log) passed and the
runner retired its synthetic data. The forecast adapter, collector and projector
passed 14/14 focused tests, including stale receipt and supplier-change refusal.
These remain candidate contracts. Trusted live-till attestation and the
registered, reviewed purchase workflow remain open.
