# Independent verification — 12 November 2026

**Disposition: partial acceptance of local repairs; further draft-contract fixes required. Still NO-GO for customer trading.**

Reviewed the shared working copy and [Luna's dated report](LUNA_REMEDIATION_REPORT_2026-11-12.md) against [the objectives](OBJECTIVES_AND_ACCEPTANCE.md). Original audit, Luna evidence and earlier reviewer snapshots are preserved. This review adds separate evidence and isolated probe scripts; it changes no application implementation, live database or deployment.

## Independently reproduced checks

| Check | Result |
|---|---|
| `node --test tests/day-use-*.test.mjs` | **194 pass / 0 fail**, including actual replay, fresh-process interruption and marker-flush failure cases |
| `npm.cmd run typecheck:day-use` | Pass; shared helpers and marker-cache dependency graph only |
| `npm.cmd run typecheck:main` | Pass; existing project scope, not a claim of whole Day Use/renderer type coverage |
| `npm.cmd run test:offline-queue-critical` | Pass in the current mixed tree |
| `npm.cmd run test:inventory-offline-sync` | Pass |
| `npm.cmd run test:financial-integrity` | Pass |
| Lodge `npm.cmd run build` | Pass with existing bundling warnings |
| Manager PWA `npm.cmd run build` | Pass |
| Luna's 20 isolated PostgreSQL cases, reproduced inside the reviewer runner | **20 pass**, followed by the additional probes below |
| Real React/Edge with production CSS and synthetic IPC | Save/filter/setup/notes, pricing labels, single session-limit control/help, provisional resource copy and entry Tab/Escape checks pass; no browser errors |

The main offline charge writer now checkpoints the stable marker and persists the charge/tender dependency graph in one queue snapshot; explicit null booking revisions and original queue dependencies are retained. Stock is not decremented again on an idempotent response. The added interruption cases are meaningful improvements over the earlier green source checks.

Desktop report summaries, Manager PWA and detail insights now call the shared conservative projection policy. The policy is an estimate, not a cash ledger or authoritative SQL report repair. The acknowledged reporting/live-schema/signed-in/installed release gates remain open.

## Executable database evidence

Runner: [scripts/day-use-independent-sql-20261112.mjs](../../../scripts/day-use-independent-sql-20261112.mjs).

Successful reviewer run: [independent probe results](independent-evidence-2026-11-12/pg-1794471815937-88db275fc1-gPVl7R/independent-probes.json), [original 20 acceptance results](independent-evidence-2026-11-12/pg-1794471815937-88db275fc1-gPVl7R/results.json), [source manifest](independent-evidence-2026-11-12/pg-1794471815937-88db275fc1-gPVl7R/source-manifest.json), [cluster identity](independent-evidence-2026-11-12/pg-1794471815937-88db275fc1-gPVl7R/identity.json), [verified retirement](independent-evidence-2026-11-12/pg-1794471815937-88db275fc1-gPVl7R/retired.json). PostgreSQL 17.6 ran only on a new loopback fixture. It was positively stopped and its data directory removed; the reviewer checked that the directory no longer exists.

The reviewer runner extends Luna's runner without changing it. It preserves the actual old two-argument delete definition before installing the drafts, then exercises omitted cases after reproducing the 20 checks. Its last probe renames the fixture-only inventory cost column to match the repository schema. This is targeted compatibility evidence, not a reconstruction or verification of the entire production schema.

Two earlier reviewer harness attempts failed before acceptance (one JavaScript declaration collision and one generated dollar-quote escaping error). Those are harness failures, not application findings. Their separate retired fixture artifacts are not the successful evidence cited above.

## Remaining findings

### N01 — P1: proposed stock SQL uses a nonexistent inventory cost column

`proposed/20261111120000_day_use_server_authority.sql:452,751`; `scripts/day-use-disposable-sql-20261112.mjs:96,146,367`.

The application baseline defines `inventory_items.latest_unit_cost`. Later repository inventory contracts use that field, and a search of subsequent `ALTER TABLE inventory_items` statements found no addition of `unit_cost`. The Day Use draft reads/returns `inventory_items.unit_cost` instead. Luna's fixture invents a `unit_cost` column on the inventory item, so the cost and reversal tests pass against a different contract.

**Executed result:** after the fixture inventory column is renamed to the repository's `latest_unit_cost`, adding a stock-linked Extra fails with PostgreSQL **42703: column "unit_cost" does not exist**. The movement table's own `unit_cost` field is real and should not be renamed along with the catalogue field.

**Required:** use the existing inventory valuation contract, derive fixture tables/columns from current repository schema where feasible, and prove create/reversal at original cost after a catalogue cost change against that compatible schema. Do not add an invented parallel item-cost field simply to make the draft test pass.

### N02 — P1: exact create replay after deletion recreates the visit and consumes stock again

`proposed/20261111120000_day_use_server_authority.sql:294-312,782-786`.

Create replay still relies on `pool_day_use.request_hash` on the mutable/deletable entry. The durable receipt table is used for update and delete but not for create. Deletion removes the only create identity/hash. A subsequent replay of the original create is treated as a new visit.

**Executed result:** create a stock-linked visit, delete it successfully, then replay the identical create. It returns a fresh success, recreates **one row**, and stock falls **6 → 5**. A safe retry must not resurrect removed work or repeat its stock/availability effects.

**Required:** independent, lodge-scoped immutable create receipts/tombstones with payload validation and consistent per-entry serialization across create/update/delete. Define the exact accepted replay response after a later deletion; never recreate it under the original operation. Add sequential and concurrent create/delete/replay tests.

### N03 — P1: name-only and keyed requests can overfill the same saved activity

`proposed/20261111120000_day_use_server_authority.sql:102-123,174-208,315-316,361-393`.

The saved template can resolve by name, but capacity identity/counting continues to use the caller's raw key/name. A keyed request counts only rows containing that key; it does not count earlier name-only bookings resolving to the same saved activity.

**Executed result:** a two-person name-only booking followed by a two-person keyed booking for the same saved activity/date/time both succeed, producing **4 guests in a 2-person session**. The fixture's existing last-place race uses the same identity representation and does not catch this case.

**Required:** derive a canonical allocation identity from the resolved saved activity, use it for locks and counting, and safely handle legacy name-only rows. Test both orderings, simultaneous mixed representations, renamed activities and independent activities with distinct identities.

### N04 — P1: changing only an event's end time does not extend its resource reservation

`proposed/20261111180000_day_use_shared_resource_contract.sql:190-232`.

The reschedule trigger shifts both allocation endpoints by the change in event start time. A change only to the event end time shifts neither allocation endpoint. No explicit independent-resource-window/offset policy is exposed by this bounded contract.

**Executed result:** an event and its exclusive resource occupy **10:00–11:00**; a Day Use request for the same resource occupies the adjacent **11:00–12:00**. Extending the event to **12:00** succeeds, while its allocation still ends at **11:00**. Thus the event's recorded extension escapes shared-resource protection.

**Required:** define and enforce whether an assignment follows the whole event span or an explicit independently timed sub-window. Whole-event resources must extend/shrink and recheck conflicts on end-only changes; independent windows need an explicit supported contract rather than an accidental retained old endpoint. Add end-only, start-only, full-span, cancellation/reactivation and concurrent-reschedule tests.

### N05 — P2: original online create recovery can still be blocked by later archive state

`src/main/domains/pool.js:430-434,470-472`.

Source review: an existing replay candidate is checked against canonical inputs and routed back to the RPC, but the later `storedTemplate.archived` rejection remains unconditional. Archiving an activity after a successful commit can prevent the original uncertain create from reaching its authoritative receipt. Other new-admission rule/capacity checks correctly distinguish a replay candidate.

**Required:** recover the original exact operation before applying current new-booking admission rules. Test commit/lost reply followed by archive or catalogue changes. Keep changed payload/key reuse blocked; do not restore the earlier unsafe shortcut that accepted changed requests locally.

## Positives and remaining UX/product scope

The draft drops the original unguarded two-argument delete overload: the reviewer's explicit anon/cross-lodge probe received **42883 (function absent)**. No new bypass finding is reported for that overload.

Plain setup pricing labels and the single aggregate people limit are retained. Resource copy distinguishes planning needs from provisional requests and says selection alone adds no charge. Current UI remains unable to certify a deployed shared allocation; RS02–RS04 must not be marked operationally complete from draft trigger tests.

P01 is still partial: `src/shared/dayUseConfig.js:13` still supplies the built-in Pool/Facility/Braai/Workspace catalogue as the fallback for a business without configured activities. Review fresh-profile defaults under the user's generic-product direction; preserve existing tenant-owned data and legacy compatibility. Do not delete historical customer configuration in a wording/default cleanup.

Browser verification: [observations](independent-evidence-2026-11-12/browser/observations.json), produced by [the independent browser script](../../../scripts/verify-day-use-browser-20261112.mjs). One maximum-people control and its aggregate explanation are present; all setup price modes retain visible associated labels. The 19 entry controls have accessible names; 14 are initially visible, optional sections are collapsed, initial focus/Tab containment/Escape pass, and custom names/save-after-warning/filter/Guest List notes still work. Queued charges expose no Clear pending action; posted entry settlement is disabled. The provisional-resource text is present. No browser errors were captured.

The mobile dialog still contains 1,691px of content in a 776px panel. These checks do not establish the entire fast workflow, all recovery/settlement dialogs, background inert behavior, screen-reader behavior or focus restoration. An initial exact-name maximum-field probe missed because the input's enclosing label also includes its help text; the corrected prefix-name probe passed. A stale resource-placeholder selector also required updating to the new visible label. These were reviewer-selector issues, not application failures.

Browser evidence uses real React and production CSS with synthetic IPC. It cannot establish installed, signed-in, physical-printer, PWA operational or deployed database acceptance. The simple routine-entry and complete accessibility objectives remain partly accepted until their stated journeys pass.

## Handoff

Keep N01–N04 open under A01/A04/A06/A10 and RS03; N05 remains part of A04. SQL report reconciliation (A07), actual caller integration, setup validation, role/tenant acceptance and deployment gates are still open as already acknowledged. Luna should add these executable counterexamples to its regression cases, update the shared checklist and provide another focused report. Do not apply or deploy the drafts during this repair work.

No Bar manual update required for this read-only Lodge review. Shared cache/queue changes still require cross-surface regression assessment before release. The mixed tree remains uncommitted; no focused commit or push is created by the reviewer because application edits belong to multiple active chats. Preserve others' work and leave a safe, specifically staged implementation commit for its owner once the repair scope is accepted.
