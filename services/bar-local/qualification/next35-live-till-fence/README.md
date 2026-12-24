# Live till fence protocol candidate

This is an unregistered protocol and verifier. The existing recovery export
uses a different challenge and an external old-host fence. Its protected
hold stays in place until replacement rejoin. Recovery receipts cannot prove
current live till tails for a forecast save.

The candidate requires a new trusted till agent that durably blocks all
mutation admission, drains in-flight work, signs the complete journal manifest
and persists its hold before responding. A hold must survive restart and remain
closed until an authenticated, definitive transaction outcome is received.
An expired challenge never authorizes automatic release. No such live agent or
outcome resolver is installed here. Offline, revoked-but-unreconciled, missing
key, timed-out and uncertain tills block the save.

The database scope lock must be taken in the same transaction as the draft
save. It locks the device registry against pairing changes and the authority
counter against normal commands. The verifier checks every signed manifest
against terminal operations while those locks are held. The draft guard in
the separate forecast candidate remains fail-closed. Integration requires a
privileged verifier boundary and a transaction-bound guard that cannot be
forged by a client or ordinary runtime SQL caller. No grants or runtime changes
are made here.

The transport must authenticate the local service to each till. A production
implementation also needs bounded timeouts, durable challenge/outcome records,
crash recovery, pairing/retirement qualification and an independent review of
all mutation paths. These tests use synthetic keys and transports only.

Run `node --test services/bar-local/qualification/next35-live-till-fence/fence.test.mjs`.
