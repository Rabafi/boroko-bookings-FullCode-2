# NEXT-35 observation authority candidate

This uninstalled SQL depends on migration 0296 and the separate
`next35-stock-observations/candidate.sql` candidate. It grants no runtime access
and registers no commands. The dedicated fixture is `qualify.mjs`. Run it only
through a reviewed registration with the project's guarded disposable database
runner and sufficient disk space. No live database is authorized.

The private `record_outlet_trading_observation` helper is intended for a future
`trading.open` or `trading.close` command. It validates the authenticated session
and an executing operation with the exact scoped payload. It derives interval
numbers and timestamps on the server, serializes outlet transitions, and
captures tracked product boundaries in deterministic order. The command must
claim, audit and finish the operation in the same transaction. A retry must use
the original operation ID and payload. Existing till shifts and planned hours
do not establish an outlet trading interval.

Only an owner or manager with the required capability may record a transition.
Raw reads require the matching committed operation for each boundary.

The private `read_stock_observation_raw` returns all full boundaries and raw
events with status `raw-unverified`, or `unknown`. Its scope and arrays can be
passed to `prepareStockObservationCollection` for consistency checking. Neither
the SQL nor that reducer certifies actual trading or produces forecasts. Missing
boundaries, changed units, excess events and late attributed sales fail closed.
No interval is created for a closed day without a separate verified protocol.

Before integration, qualify all sale paths against the same outlet lock and
trading state, including offline replay and corrections. Serialize catalogue
changes with capture, and prove complete product coverage and consistent stock
snapshots under concurrent trading. Physical opening and closure need an
explicit authorized operator workflow and evidence policy. Handle authority
epoch changes and unfinished intervals through reviewed recovery.

The service must separately challenge every registered till for a signed,
current journal tail and reconcile each terminal operation against authoritative
receipts. A client flag, a prior export, or a recovery-only fence cannot prove
current coverage. Only a qualified trusted service may write the attestation
binding the exact boundary IDs, scope, authority epoch and verified digest.
Then qualify the bounded read, stale-page retries, forecasting and reviewed
purchase workflow. Test lock ordering, load, retention and migration recovery
before assigning migration numbers or granting any runtime entry point.
