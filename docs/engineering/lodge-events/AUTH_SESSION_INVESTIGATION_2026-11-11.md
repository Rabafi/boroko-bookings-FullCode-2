# Recurring desktop authentication and silent empty-data investigation

Date: 11 November 2026, Africa/Gaborone. Scope: user-reported loss of bookings and other data during normal use, recoverable by signing in again. The user explicitly ruled out development reload and sleep/reconnect as the usual trigger. Investigation only; no production/session changes or application implementation were performed.

## Confirmed failure chain

The renderer's display user, the main-process current user, and the authenticated backend client can disagree. The application lacks a shared runtime recovery state to reconcile them. Several IPC readers hide authorization failure as a successful empty result, so the operator sees missing records instead of a sign-in problem.

1. `authSession.validateCurrentSession` returns the current user when the backend token is absent, including while online. It does not fence replay authority on that path.
2. Its catch block returns the current user for every error, including an authoritative access error. This treats authentication failure and temporary network trouble alike.
3. An empty server validation result does clear the main user, backend session and active nonce. However, `App.jsx` uses `return validated || restored`, retaining the prior restored identity in the flow after validation returned null. The renderer's `user` remains its separate local state; there is no general runtime auth-status subscription.
4. `getAccessSnapshot` rejects a missing main-process user with `Not authenticated`. `bookings:getAll` and `customers:getAll` catch all errors and return `[]`; `bookings:getCollectionsSummary` returns `{count:0,amount:0}`. Events list has similar swallowing. The UI cannot distinguish an empty lodge from denied access.
5. `Layout.jsx` can display `Synced` from connectivity/queue conditions without checking backend authentication. `checkOnline` deliberately probes unauthenticated server reachability; reachability is not proof that a signed-in request works.
6. Current startup validation is not a shared runtime session monitor. Reconnect timers check reachability/replay flags but do not establish authoritative session validity before every recovery cycle.

## Independent reproduction

`node scratchpad/auth-session-state-probe-20261111.mjs` executed the actual current `validateCurrentSession` function body with synthetic state and dependency stubs, no Electron, customer files or network. It observed:

| Scenario | Observed result |
|---|---|
| Online, display user exists, backend token missing | User returned; replay flag still true |
| Server returns `42501 / Access denied for this lodge` | User returned; replay flag still true |
| Server returns no session | Main user cleared and nonce removal invoked; renderer fallback expression retains prior user |

This probe demonstrates current defects; it is not passing acceptance coverage for a fix. An initial attempt to use the repository's Electron stub loader could not load `safeStorage`; the standalone probe avoids that harness limitation.

## Read-only local and production evidence

The development app's active profile is Hillsview (`938f5dfc-0a15-4cda-b24b-3ae04c54d0f3`). Its diagnostic cache held 33 `Access denied for this lodge` incidents in `financial.reconciliation.rpc`. Incidents span 6–11 November. Latest sampled timestamps were 11 November 22:42, 22:57 and 23:07 local time. A new successful-looking server desktop session was created at 22:43 local time; denied requests continued afterward.

At inspection, the active profile's `session-nonce.json` was absent, while `trusted-sessions.json` existed and had been updated at approximately 22:43. The investigator did not decrypt it or print tokens. The absence establishes a restore gap at that moment, not which code path removed the nonce.

The local cache still contained **273 bookings, 263 customers and 12 rooms**. No cached records were deleted by this investigation. The empty screen therefore does not establish lost business records.

The 18 most recent Hillsview server session metadata rows sampled were not revoked or expired. Desktop expiry extends into December/January. This does not prove that the failing request carried one of those tokens, but it means ordinary server expiry is not established as the cause. `validate_app_session` and the session-header parser were reviewed read-only; the parser recognizes the client's `x-boroko-session` header.

## What remains unproven

The exact transition which first drops/misbinds the session during ordinary use is not captured by existing logs. The visible incident log records denied financial checks but not the preceding token/client generation or nonce removal reason. Do not claim that sleep, a development reload, expiry, revocation or user error caused it.

Luna's event-details preflight rebinds the existing desktop token before that RPC. That is a narrow mitigation, not proof of an app-wide lifecycle fix.

## Required implementation and acceptance

1. Establish one main-owned runtime session status with explicit authenticated, offline-trusted, validation-unavailable and sign-in-required states. Publish safe status changes to the renderer. A cached display user is not backend authority.
2. Centralize classification of expired/invalid session versus network/timeout versus a genuine role/lodge denial. A generic `42501` must trigger safe scoped validation, not automatic logout or privilege relaxation. Reject revoked/expired/wrong-lodge sessions; do not extend them locally.
3. For a valid existing same-actor/same-lodge token, repair a lost client binding through one bounded, single-flight validation/rebind. Compare a session generation before applying results so an old failure cannot clear a newer login or another lodge's session. Do not silently password-unlock a trusted offline record or use service-role credentials.
4. On authentication loss, emit a persistent, plain-language message and provide a sign-in action. Preserve unsent work and stable financial operation keys. Same-user reauthentication can restore safe drafts; changing user/lodge must not expose prior drafts or cached data. Pause remote financial submission/replay until authority is re-established.
5. Stop turning authorization/read failure into empty bookings/customers/events and zero collection totals. Keep an explicitly stale, same-lodge cache only when that user's current offline authorization permits it. Otherwise show unavailable/locked, not zero or no bookings.
6. Make the header distinguish internet reachability, authentication and actual sync completion. `Synced` must not conceal a missing/invalid session. Recheck appropriately during normal runtime, focus/reconnect and before protected remote operations without unnecessary repeated logins.
7. Add bounded, redacted transition diagnostics: reason, session generation, actor/lodge identifiers, token-present boolean, client-bound boolean, server error class and timestamp. Never record passwords, raw tokens, token hashes, cookies or offline unlock hashes. Include nonce-removal reasons.
8. Prove missing token, invalid/revoked/expired session, wrong lodge/role, temporary timeout, same-actor rebind, concurrent recovery, old response after new login, ordinary runtime failure, preserved booking/payment intent and visible global recovery. Cover silent list/zero-total handlers, safe cache behavior and preload/main/renderer contracts. Recheck applicable Hotel/cloud POS and PWA callers; keep commissioned local Bar authority separate.

No Bar customer workflow was changed by this investigation. Any later shared authentication implementation must assess manual impact and its affected product surfaces.

## Implementation follow-up — 11 November 2026

The main-process auth state now exposes `checking`, `authenticated`, `offline_trusted`, `validation_unavailable`, `sign_in_required` and `access_denied`, with redacted generation/actor/lodge/token-presence/client-binding transition data. A missing online backend token fails closed unless the encrypted nonce provides a same-actor/same-lodge token for server validation. Session validation is single-flight and ignores responses if the actor, lodge, token or generation changed. Access denial and connectivity failure both pause replay, but remain distinct. Renderer status is refreshed on reconnect, focus and a one-minute cadence; loss of server session clears the separate cached display identity and leaves an explicit sign-in action.

Customer, booking, event and collection-summary IPC reads no longer disguise access failures as empty collections or zero balances. Collection totals return an unavailable state on failure. The global shell shows unverified auth separately from connectivity and completed sync. A financial replay authorization/session rejection is classified through the same recovery helper and stops the replay loop with the stable operation still queued. No production session or data changes were made.

Regression coverage: `node --test tests/auth-runtime-recovery.test.mjs` passed **5/5**, covering missing online token, 42501 denial, transient network failure, old-generation response after a new login, and read/summary failure contracts. Event source regression passed; durable event operation tests passed **7/7**. Main and renderer typechecks passed. Remaining acceptance work includes real renderer lifecycle validation, broader hotel/cloud-POS sync-path checks, and explicit Bar manual/package verification because the shared shell changes its visible recovery guidance. A source build is still required. The investigation does not establish the original incident's exact initiating transition.
