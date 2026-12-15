# Independent auth/event follow-up review — 12 November 2026

Reviewed the user's implementation checkpoint in the mixed working tree, whose latest commit was `66aac055`. Review only: no application edits, production changes, commits, pushes or release actions. Luna was sent the reproduced findings to continue the authorized implementation.

## Independently passed checks

- `node --test tests/auth-runtime-recovery.test.mjs`: 5/5.
- `npm.cmd run test:lodge-event-invoice-model`: 11/11.
- `npm.cmd run test:lodge-event-durable-intents`: 7/7.
- `node tests/events-venues-regression.test.mjs`: passed.
- Main and renderer typechecks: passed.
- The pricing/auth disposable fixture's existing assertions passed before the added direct-payment replay assertion failed. Its transaction was additionally guarded by the server marker, exact approved project ref, database name, disposable environment and mutation flag, and all synthetic SQL writes rolled back.

These results do not cover the failures below. A fresh build or installed UI acceptance was not performed by this reviewer.

## P1: old validation reattaches its token after a newer login

`validateCurrentSessionImpl` captures actor/lodge/token/generation, then awaits `checkOnline`. It calls `applyBackendSession(session)` before checking whether that captured context is still current. A newer login during reachability can therefore be overwritten with the old token. The later RPC response check returns the new user but does not undo the overwritten backend session.

`node scratchpad/auth-session-review-probe-20261112.mjs` executes the current actual function body with synthetic dependencies. It reproduced `currentUser=actor-new` and `backendSession.token=token-old` after the new login. No credentials or network are used.

Recheck scope after every asynchronous boundary, before changing the backend client, offline/timeout status or persistence. Include the post-presence nonce-write boundary. The test currently covers a change during the validation RPC, not one during reachability or persistence.

## P1: a failed request clears a successfully validated current session

`reportAuthRequestFailure` revalidates after a `Not authenticated` error. When validation succeeds and the current status is `authenticated`, it clears the user, backend session and nonce anyway. A request from an older session can consequently sign out a valid newer login; a successfully repaired binding is also discarded.

The same synthetic probe reproduced a successful current-session validation followed by `currentUser=null`, `backendSession=null` and `sign_in_required` from handling the old error. Bind request failures to their original actor/lodge/token/generation and never let an older request override a newer successful login. Successful current validation must not itself be treated as grounds to invalidate that session.

## P1: direct payment exact retry fails after balance changes

Migration `20261111090000_event_pricing_and_edit_integrity.sql` inserts new-operation pricing/balance validation before `update_event_payment` checks for an existing matching idempotency receipt.

Independent reproduction appended to the rolled-back pricing/auth fixture:

1. Create the fixture's room-priced event with a P500 consolidated charge.
2. Record a P500 payment through `update_event_payment` with a fixed operation key: success.
3. Repeat the identical RPC arguments/key: rejected with `Payment exceeds the current consolidated event invoice balance`.

The additional assertion raised `DIRECT_PAYMENT_RETRY_REGRESSION: committed payment rejected on exact retry`. The transaction rolled back. This affects queued direct event RPCs from older clients even though the consolidated wrapper performs its own replay lookup earlier.

Resolve and validate the scoped original payload-bound receipt before checking current pricing, balance or state for a new operation. Prove full-balance exact retry, changed payload rejection and no duplicate ledger effect.

## Release boundary

Fresh read-only migration checks: production has **507** versions through `20261021090000`; disposable has **519** through `20261111100000`. This confirms the new event migration chain is not deployed to production at this checkpoint.

The visible status feed and explicit cancellation/price UI are present, but the three reproduced defects above prevent accepting this checkpoint as complete. Approved Bar documentation/quick-start/screenshot/checksum and packaged offline guide evidence are also still pending in the impact assessment. Preserve unrelated work and continue a focused commit/release path after the defects and applicable gates pass. No live Hillsview repair or agreed final charge is established by this review.

## Implementation follow-up — 12 November 2026

- The auth validator now checks generation, actor, lodge and token immediately after reachability and RPC waits, before rebinding the backend client, and after the presence await before nonce persistence. Protected IPC reads and sync replay capture and pass their originating auth context to the failure reporter. Stale request failures are ignored; only validation clears a confirmed missing/revoked session.
- `tests/auth-runtime-recovery.test.mjs` now passes **8/8**, including the reported reachability race, stale `Not authenticated` reporter path, confirmed revocation clearing and request-context wiring. Event source regression passes; main and renderer typechecks pass; `npm.cmd run build` passes.
- The local `20261111090000` file was restored to byte-for-byte equality with the already-applied disposable migration-history statement. Forward migration `20261112090000_event_payment_idempotency_before_balance_guard.sql` was applied to the explicitly marker-verified disposable project and recorded as its latest version; readback confirms the guard follows idempotency resolution. `node tests/lodge-event-pricing-auth-disposable.mjs` passes with the P500 room-backed full-balance payment, exact same-key retry, changed-payload rejection and one-receipt assertion in its rolled-back transaction.
- This follow-up changed no production database and performed no live data repair. Production remains read-only at the last verified 507 migrations through `20261021090000`. Bar guide and packaged-guide checks apply only to a Bar product release; they are outside this Lodge release. No Lodge installer packaging was attempted by request; no commit, push or release was performed.

## Independent closure check — 12 November 2026

The three reproduced defects identified in this review are closed in the updated source/disposable candidate:

- Independently reran auth runtime recovery: **8/8 pass**, including the reachability race and stale request context rejection. Source review confirms successful validation is no longer followed by unconditional clearing in the failed-request reporter; current invalid/revoked sessions still clear through validation. Session checks precede backend rebinding and nonce persistence after asynchronous waits.
- Independently reran the event source regression and main/renderer typechecks: passed.
- Independently reran the current pricing/auth/edit/payment rollback fixture with an additional exact server-marker assertion in the transaction: passed. Full P500 payment, exact replay, changed payload rejection and the single-receipt assertion now succeed together. All synthetic writes rolled back.
- Read-only disposable history contains **520** versions through `20261112090000`. The exact local bytes of `20261111090000` match its single recorded history statement (MD5 `0363722e1504d85f2b42bd61ffc00716`); the correction is a later forward migration.
- Fresh read-only production history remains **507** through `20261021090000`.

This closes these specific source/database regression findings. It does not establish installed runtime acceptance, the original normal-use failure's initial trigger, production deployment/customer repair, release documentation completion, a focused commit/push or a published signed installer. No application or production changes were performed by this closure reviewer.

## Current Lodge-only scope clarification

The user explicitly scoped this delivery to Lodge and deferred `.exe` packaging. Bar manual/quick-start/screenshots and packaged-guide checks apply to a later Bar product release; they do not block this Lodge-only delivery. Earlier broad documentation-gate wording in this dated review is superseded by that scope instruction.

Independent checks after the scope correction: Events source regression, offline queue critical regression, Hotel folio intents 12/12, event invoice model 11/11 and durable event intents 7/7 passed. The two changed queue assertions now check the current Events list/cancellation APIs instead of the removed legacy list/delete fallback; this agrees with the actual UI change. Production migration qualification and scoped customer repair remain separate outstanding work. This check did not deploy SQL or package an installer.
