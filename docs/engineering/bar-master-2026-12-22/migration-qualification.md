# Local migration qualification

The identity-checked disposable PostgreSQL 17.6 runner created a new loopback
cluster for each run. No application database was used. Successful disposable
data was retired after the runner verified shutdown. Logs and target identity
remain in `.tmp/bar-isolated-tests`.

| Evidence | Result |
| --- | --- |
| `db-migration-qualification.log` | Passed interruption before and after version recording, concurrent starts, checksum refusal before a pending tail, idempotent rerun, all 31 gap subsets and the existing 0240 entitlement upgrade. |
| `db-trading-upgrade.log` | Passed 0274 current-byte prefix to current chain through 0278 with a synthetic taxable sale, partial return, open tab, source journals and licence. Operation identities, hashes, amounts, links and versions survived. Exact sale replay and a no-op rerun passed. |
| `db-owner-addon-preferences.log` | Passed scoped, versioned owner preference checks on the freshly bootstrapped chain through 0278. |
| `db-sales-suggestions.log` | Passed scoped committed-basket, return, permission, historical-context and catalogue-version checks through 0277. |

The five-gap test changes only synthetic history metadata after a fresh build.
It verifies admission and preservation of the gaps, not the complete original
lineage-A effective schema. The trading upgrade uses current migration bytes
for its 0274 prefix and does not represent an installed historical customer
copy. No Windows installer, service-account restart, reboot or physical-device
qualification is established by these tests.
