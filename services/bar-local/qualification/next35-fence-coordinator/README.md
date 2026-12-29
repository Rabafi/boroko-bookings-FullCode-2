# Live fence authority coordinator candidate

This unregistered source candidate signs only challenges recorded against a
trusted pairing-registry entry. It verifies the till's signed hold response
before accepting it. It signs a release only after an injected trusted resolver
independently proves the exact durable transaction, review and complete set of
challenge/hold bindings. Caller hints are never outcome proof. A recorded
outcome is immutable and replay uses the original timestamp.

The `store.transact` dependency must provide durable, exclusive, atomic state
with identity `{ version: 1, identity, challenges }`. It may acquire and commit
asynchronously, but its callback is synchronous. It must resolve only after
commit, roll back on callback or commit failure, and serialize competing
transactions across processes. All coordinator methods return promises and
must be awaited. The tests use an asynchronous serialized in-memory store and
synthetic keys only. No key provisioning, persistence implementation,
pairing lookup, database outcome resolver or runtime wiring is supplied here.
The resolver must prove that the holds were bound to the actual locked save
transaction, including all participants, and that the transaction definitively
committed or rolled back. A lost response or an expired unrecorded hold remains
blocked pending a separately authenticated recovery protocol. Never infer
rollback from timeout or connection loss.

Before integration, qualify durable storage and anti-rollback protection,
transaction-scoped authorization, service/till key rotation, authenticated
transport, restart recovery and every till mutation admission path. The SQL
forecast guard remains closed. Run the source tests with
`node --test services/bar-local/qualification/next35-fence-coordinator/coordinator.test.mjs`.
