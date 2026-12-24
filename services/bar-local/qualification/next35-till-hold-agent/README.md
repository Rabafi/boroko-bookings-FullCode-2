# NEXT-35 till hold agent candidate

This is a qualification candidate. Nothing imports it into either till or the
local service. It uses the existing journal envelope, payload hash, protected
record decoder and live fence response format. Tests use synthetic keys and
temporary files only.

`beginMutation` persists an admission before the caller writes or sends an
operation. An unresolved admission prevents another mutation. A repeated
terminal operation returns its original status after checking the exact
envelope. `completeMutation` removes an admission only after the original
journal contains a matching terminal record. Its caller must first ensure all
work for that admission has stopped. Unknown outcomes remain pending.

An authenticated service challenge persists a hold before draining. The agent
signs a manifest only after admissions drain and the full journal is checked.
The manifest contains terminal operations and the digest of the original
encoded frames. Cancelled work is excluded only when the validated state
transitions show it never entered sending. A repeated challenge returns the
same signed response while it is fresh and the journal is unchanged. An
expired challenge never releases a hold. A signed definitive outcome bound to
the exact challenge and hold releases it, including after expiry. Replaying
the same outcome is harmless. A conflicting outcome is refused.

## Required before integration

1. Route every mutation admission, including retries, journal writes, admin
   actions and both till implementations, through a single enforced boundary.
   Establish how non command mutations receive an equivalent durable ticket.
   No path may dispatch or change durable state outside the boundary. The
   present application has no such universal interception point.
2. Supply the original exclusive journal and OS protected decoder. Qualify
   journal completeness, recovery, receipt verification, concurrent admission
   and the exact point at which command work has stopped. Test large journals
   and retain a safe policy for the current 2,000 operation manifest limit.
3. Provision and rotate a trusted service signing identity through authenticated
   pairing. Sign challenges using `bar-live-till-fence-auth-v1`. Sign outcomes
   using `bar-live-till-fence-outcome-v1` only after the durable resolver proves
   the precise transaction committed or rolled back. The signed outcome binds
   the challenge, hold ID and transaction ID. The existing service coordinator
   needs the authenticated wrappers and durable challenge/outcome mapping.
4. Add authenticated status and recovery for a hold whose response was lost,
   or whose challenge expired while draining. Such holds currently remain
   closed and require reviewed recovery. A timeout or uncertain result cannot
   establish a safe release.
5. Qualify storage permissions, anti rollback protection, exclusive process
   ownership, filesystem crash behavior and power loss on supported Windows
   devices. The candidate writes and fsyncs a new state file before rename.
   Node has no portable Windows directory fsync. The checksum detects accidental
   damage and provides no protection against local tampering or restoration of
   an older state. A crashed writer can leave a lock that requires reviewed
   recovery. Never clear it based on elapsed time alone.
6. Bind verified manifests to the privileged, transaction scoped database guard
   and retain all till holds through the definitive commit outcome. Qualify
   pairing, retirement, service restart, clock changes, lost responses and
   resolver recovery. The forecast draft SQL remains fail closed.

Run the local synthetic checks with
`node --test services/bar-local/qualification/next35-till-hold-agent/agent.test.mjs`.
The tests reopen the persisted state and journal, exercise interrupted and
uncertain work, verify signed outcomes and reject corrupt or conflicting input.
They do not establish installed or hardware qualification.
