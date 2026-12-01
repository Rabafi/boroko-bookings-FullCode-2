# Independent verification — 13 November 2026

**Disposition: N01–N05 corrected at the tested boundaries; two integration gaps remain. NO-GO for customer trading.**

Reviewed the follow-up in [Luna's report](LUNA_REMEDIATION_REPORT_2026-11-12.md), the current source and [the objective checklist](OBJECTIVES_AND_ACCEPTANCE.md). This review adds separate probes/evidence; no application implementation, live database, migration or deployment was changed by the reviewer. Other chats' mixed-tree changes are preserved.

## Reproduced evidence

- `node --test tests/day-use-*.test.mjs`: **199 pass / 0 fail**. Includes exact archived-template replay and fresh empty catalogue/saved tenant compatibility checks.
- `npm.cmd run typecheck:day-use`: pass; scoped shared helpers and marker-cache graph, not a claim of full page/main domain typing.
- `npm.cmd run typecheck:main`: pass in its existing project scope.
- `npm.cmd run manager:build`: pass.
- Lodge `npm.cmd run build`: pass with existing bundling warnings.
- **All 24 supplied SQL cases reproduced** on a new nonce-named, loopback PostgreSQL 17.6 fixture, followed by the additional probes below. Runner: [day-use-independent-sql-20261113.mjs](../../../scripts/day-use-independent-sql-20261113.mjs). It extends the current Luna runner without modifying Luna's script or earlier evidence.

SQL evidence: [24 acceptance results](independent-evidence-2026-11-13/pg-1794521895169-e760133f85-0oRZXW/results.json), [additional observations](independent-evidence-2026-11-13/pg-1794521895169-e760133f85-0oRZXW/independent-probes.json), [source manifest](independent-evidence-2026-11-13/pg-1794521895169-e760133f85-0oRZXW/source-manifest.json), [cluster identity](independent-evidence-2026-11-13/pg-1794521895169-e760133f85-0oRZXW/identity.json), [retirement](independent-evidence-2026-11-13/pg-1794521895169-e760133f85-0oRZXW/retired.json). This remains a fixture schema with session stubs, not the linked production schema or an installed signed-in acceptance pass.

Main-boundary evidence: [main probe](independent-evidence-2026-11-13/main-probes.json), produced by [day-use-independent-main-20261113.mjs](../../../scripts/day-use-independent-main-20261113.mjs). It bundles the real domain/cache code with an isolated temporary profile and a synthetic server receipt matching the SQL tombstone response. Actual code hashes are recorded. No live write is used.

## Previous findings

| Finding | Reviewer disposition |
|---|---|
| N01 — incorrect catalogue cost column | **Verified corrected locally.** Draft and fixture use `inventory_items.latest_unit_cost`; movement `unit_cost` remains unchanged. Original-cost reversal after catalogue changes passes. |
| N02 — create replay after deletion | **SQL boundary verified corrected.** Immutable create receipt survives deletion; sequential and concurrent replay/delete do not recreate the row or consume again. Independent added replay: zero rows; stock **6 → 6**; receipt contains `deleted:true`. Caller integration remains open as N06 below. |
| N03 — mixed name/key overbooking | **Verified corrected in the isolated draft.** Saved activity resolves to canonical key; both orderings and mixed concurrent last-place attempts pass; a distinct activity remains independent. |
| N04 — end-only event extension | **Verified corrected for edits in the isolated draft.** Conflicting extension is rejected atomically; later extension, start change and shrink update the resource window. Initial assignment semantics remain inconsistent as N07 below. |
| N05 — archive blocks exact retry | **Verified corrected at the tested main boundary.** Existing exact candidate bypasses the current archive admission check and reaches authoritative replay; changed request remains rejected. The broader original-request/receipt integration remains subject to the active checklist. |
| P01 — bundled catalogue defaults | **Verified corrected locally.** Default activity/resource arrays are empty; focused tests preserve explicitly saved tenant configuration. Legacy storage values remain for compatibility. This does not certify every product surface/default. |

## Remaining actionable findings

### N06 — P1: the client discards the deleted receipt and locally resurrects the visit

`src/main/domains/pool.js:592-612`; `src/renderer/src/components/DayUse.jsx:1230-1254`; queue replay integration in `src/main/domains/infrastructure.js`.

The corrected create RPC returns `{success:true, id, total, balance_due, idempotent:true, deleted:true}` for an original operation whose visit was later deleted. The main writer treats every successful response as a live saved visit: it writes a reconstructed `checked_in` row into `pool-day-use`, returns an ID/total and drops `deleted`.

**Executed main-module result:** a tombstone response creates a cached active pending-booking-charge row with a P100 balance. The returned object carries `idempotent:true` but no deleted state. The database correctly contains no visit; the local cache now says it exists.

**Caller consequence, source-traced:** renderer Save calls `runDayUseCharge` whenever the add result has an ID and a booking was selected. It cannot distinguish the tombstone from a live visit, so it can continue a charge flow for removed work. Queue replay also treats a successful create receipt as prerequisite completion without inspecting a deleted lifecycle outcome; review whether dependent financial work may proceed. This review reproduces the main/cache failure and traces the renderer/queue conditions; it does not claim a live ledger charge was executed.

**Required:** carry an explicit authoritative lifecycle result through main/IPC/renderer/replay; do not cache a tombstone as active, log a new visit or continue its dependent tender/charge workflow. Define safe operator guidance and recovery for the original removed operation. Test deleted create replay end to end through main and actual renderer, and queued create tombstone with dependent charge/update, including restart and ambiguous reply recovery. An idempotency success is not proof the visit is currently live.

### N07 — P1: the whole-event resource contract is not enforced when an allocation is inserted

`proposed/20261111180000_day_use_shared_resource_contract.sql:162-184,194-235`.

The revised reschedule function states that each resource follows the whole event interval and rewrites all allocations to the event start/end. The allocation insert/update trigger still accepts arbitrary `new.start_at/end_at` without matching or deriving the event interval. Thus the same assignment has one meaning on insertion and a different meaning after editing the event.

**Executed result:** create a **10:00–12:00** event, insert its exclusive resource allocation for **10:00–11:00**, then request the same resource through Day Use for **11:00–12:00**. Both writes succeed. Under the declared whole-event policy the event should occupy the resource until 12:00, so the second allocation should conflict.

**Required:** apply the same interval policy in every allocation writer and trigger, including initial creation and direct allocation updates. If the chosen bounded contract is whole-event, derive/validate the full event span atomically before admission. Trace the existing Events caller rather than silently changing legitimate independently timed allocations; if independent windows are supported, model that choice explicitly and preserve it on edits. Add initial undersized/oversized/different-date allocation, direct update, concurrent event-edit/allocation, and unchanged full-span acceptance cases. Do not rely solely on the later reschedule trigger.

## Remaining objectives and release boundary

Keep N06 active under A03–A05/A08 and N07 under RS03/A06/A10. Closing the original counterexample at one SQL boundary does not close the connected user workflow. Shared resource confirmation, authoritative SQL report reconciliation, full setup/rule validation, caller/role/tenant integration, signed-in installed acceptance, linked-schema verification and deployment gates remain open as the reports already acknowledge.

The UX browser evidence from 12 November is a dated snapshot. This round changed main/server/default contracts and did not re-certify every dialog/printing/mobile journey. Retain all U/RS objectives and their partial acceptance states until their own evidence is complete.

No Bar manual update required for this internal Lodge review. No safe focused implementation commit/push is made by the reviewer: the large shared working tree contains other chats' active edits. The implementation owner must isolate its accepted files and record any commit/push blocker without staging others' changes.
