# Disposable Restaurant catalogue migration fixture

These SQL files define a small representative schema and synthetic catalogue data for checking `20261117100000_restaurant_pos_price_catalog_version.sql`. They contain no customer data and do not connect to Supabase or the BarLocal PostgreSQL service.

`seed.sql` creates the minimum catalogue tables and an old active catalogue. The runner applies the real Restaurant catalogue migration, then `migration-assertions.sql` verifies copied package/add-on/entitlement fields, preserved add-on dependencies and scopes, the approved Restaurant prices, unchanged non-Restaurant prices, and a synthetic P8,999 issued-quote record.

`activation-fixtures.sql` creates synthetic old-version and new-version quote requests plus minimal licence/settings/audit tables. The runner extracts the current `activate_subscription_request` definition from `supabase/migrations/20261021090000_bar_addon_dependencies_and_prices.sql`, installs it, and invokes it with `activation-assertions.sql`. Two dependencies (`_commercial_addon_dependency_error` and `_subscription_state`) are stubbed because the fixtures select no add-ons and do not test subscription-state policy. The assertion verifies the old quote activates at P8,999 under `2026-10-test-old` and the new quote at P13,999 under `2026-11-restaurant-pos-1`.

## Run

From the repository root, run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\run-commercial-catalog-disposable-postgres.ps1
```

The runner uses the repository's bundled PostgreSQL 17 binaries by default, initializes a uniquely named cluster under `.tmp`, binds only to `127.0.0.1` on an ephemeral port, and removes its cluster in `finally`. It refuses to reuse an existing directory and never reads or connects to a configured database URL. Pass `-KeepCluster` only when debugging a synthetic run; the runner prints its disposable path and still stops the server.

## Scope and limits

This is a disposable PostgreSQL runtime check, not a full Supabase migration-chain test. The schema omits RLS, Supabase roles/auth, triggers and unrelated columns. The activation function is copied from the current migration source and installed over minimal tables; it is not proof that the whole historical function migration applies cleanly to a fully migrated Supabase project. The fixture does not seed pre-existing request, licence, or invoice rows before applying the catalogue migration. Existing-record preservation is also covered by `npm run test:commercial` source-contract assertions. No result here establishes linked or production deployment state.
