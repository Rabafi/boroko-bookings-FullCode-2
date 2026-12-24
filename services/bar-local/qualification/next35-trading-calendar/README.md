# NEXT-35 calendar qualification

The reviewed SQL snapshot is retained here for provenance. The integrated
migration is `db/migrations/0296_trading_calendar.sql`. Its command and query
contracts are registered. The settings read and command recheck the Stock Pro
owner preference, and the dispatcher remains volatile. The owner screen and
observed availability evidence remain separate integration work.

Run only on an approved development host with sufficient free space:

```text
node services/bar-local/scripts/run-isolated-db.mjs --qualification-next35-calendar
```

The standard runner requires 4 GiB free by default, creates a new loopback-only
nonce-named PostgreSQL cluster, checks its identity and stops it afterward.
The fixture uses the guarded project harness and checks installed-chain rerun,
owner access, outlet scope, disabled add-ons,
replay, invalid input, concurrent revisions, dated exceptions and DST gaps and
folds. Logs and identity evidence are retained by the runner. The fixture
calls SQL directly. It cannot prove packaged migration, service routing or owner UI.

Planned hours are not observed opening or stock availability evidence. Forecast
and order recommendations still require independently verified observed-day,
product availability and unit history. No production deployment or live data
is authorized by this qualification.
