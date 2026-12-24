# Packaged Practice setup token failure · 24 December 2026

## Finding

The current Windows x64 1.5.8 installer was installed into a new per-user temporary directory and its application launched. Three extended Practice setup attempts then failed while PostgreSQL 17 `initdb.exe` was creating the isolated Practice cluster. The exact installed-app attempt is in [the rerun log](installer-final-practice-installed-rerun.log). Its log says `could not create restricted token: error code 87` and `could not re-execute with restricted token: error code 87`. The process had created only the new synthetic Practice cluster path when it stopped. It did not reach service provisioning, owner sign-in or trading.

Windows error 87 is `ERROR_INVALID_PARAMETER`. PostgreSQL's Windows frontend calls `CreateRestrictedToken` to remove administrator and power-user access and reduce privileges before re-executing `initdb`. The messages identify failure in that restricted-token call and the subsequent re-execution. They do not identify which input Windows rejected or establish the underlying Windows cause. PostgreSQL documents this restricted-token step in its [PostgreSQL 17 source](https://github.com/postgres/postgres/blob/REL_17_STABLE/src/common/restricted_token.c), and Microsoft describes the access restrictions provided by [restricted tokens](https://learn.microsoft.com/en-us/windows/win32/secauthz/restricted-tokens).

The Practice caller in `src/main/bar-local/training.ts` invokes the bundled `initdb.exe` directly with a fresh disposable data directory. It passes no `PG_RESTRICT_EXEC` override, strips inherited database and application variables, and keeps Practice's PostgreSQL and HTTP services on loopback. No code path was found that supplies a malformed token argument to PostgreSQL. An earlier isolated packaged Practice login did pass, but its evidence does not bind the test executable to the current installer SHA-256, so it cannot establish current-artifact behavior.

## Decision

No product-code fallback was added. Bypassing PostgreSQL's restricted-token re-execution by setting `PG_RESTRICT_EXEC=1` or launching the server directly would skip a database security boundary. The test-only and recovery-drill direct-start workarounds are restricted to nonce-owned disposable fixtures and verify the started cluster identity. Extending those workarounds to a user's persistent Practice database needs a separate security review and proof that the hosting process is not elevated. The recorded error alone does not provide that proof or justify changing PostgreSQL security behavior.

The current installer therefore remains unqualified for fresh Practice setup, Practice owner sign-in, sales, handover, reset and Practice recovery. The installed app launch and executable/archive hash checks passed. A complete qualification needs a clean Windows x64 run where bundled PostgreSQL creates its cluster using its normal restricted-token path, followed by the existing owner sign-in and trading steps. The three failed synthetic fixture roots and logs are preserved by the test harness.

This diagnosis does not change an operator or customer workflow. No manual or quick-start update was required.
