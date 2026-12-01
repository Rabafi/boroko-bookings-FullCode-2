# Day Use and connected hospitality objectives

Updated: **12 November 2026, Africa/Gaborone**.

This is the shared checklist requested by the user so agreed work is not lost between chats. Luna implements the active objectives; the originating reviewer checks the results independently. Keep this file current throughout implementation and link evidence beside the relevant objective. **A report, mock, passing source test or unapplied SQL draft is not operational completion.**

Implementation chat: **Fix Day Use audit verification findings**, thread `01a1cc60-4458-7e63-add3-598bd0f091de`, host `local`. Reviewer chat: **Audit Mokolodi day-use plan**, thread `01a1ca0d-91d0-7f53-9a8c-b7c947eda4d6`.

## Status rules

- **Active**: authorized implementation that remains unfinished or unverified.
- **Reported implemented**: Luna reports changes; independent acceptance is pending.
- **Verified locally**: the reviewer has checked the stated behavior in isolated tests/browser. Deployment and server acceptance remain separate.
- **Draft server contract**: proposed SQL or API contract only; not applied or qualified.
- **Recorded for next build**: agreed requirement captured for sequencing, not silently added to this repair pass.
- **Decision needed**: candidate feature or customer policy that has not been selected.

For each active item Luna must record: affected pages/contracts, files, behavior/failure cases tested, exact evidence, remaining gaps, server/deployment state and reviewer disposition. Split a partly finished objective into explicit parts rather than marking the whole objective complete. Keep superseded evidence as a dated snapshot.

## Product rules applying to every objective

| ID | Agreed objective | Acceptance |
|---|---|---|
| P01 | Serve a configurable hospitality product; use Mokolodi as a benchmark. | Businesses own names, services, rules, resources and accommodation products. No customer names, wildlife catalogue or “Rhino Tracking” bundled preset in product defaults/required fields/enums. Review visible wording/defaults; retain safe compatibility with existing data. |
| P02 | Configuration changes behavior, not just labels. | Shared/exclusive allocation, capacity, price, eligibility, resources and accommodation allocation have real contracts where enabled. No promise based only on a renamed room/resource. |
| P03 | Keep each page focused and connected. | Day Use handles activity/day-visit operations; Events & Venues handles organized functions/space arrangements; Bookings handles stays. Shared customers/resources/billing link the records without recapture or duplicated charges. Do not put every feature in Day Use or replace the Lodge event flow with the separate Hotel venue page. |
| P04 | Simple, effective operation with proportionate guardrails. | Plain language, optional detail, clear totals/actions and useful recovery. Server authorization, tenancy, atomic finance/stock/availability, audit and exact retry envelopes follow [AGENTS.md](../../../AGENTS.md). |

**12 November disposition:** Day Use wording is more generic and the mobile summary now fits a 390px browser viewport. The operator workflow and cross-surface resource model remain partial; authoritative SQL contracts are drafts. See [the 12 November remediation report](LUNA_REMEDIATION_REPORT_2026-11-12.md) for ID-by-ID status. No customer setup, live schema change, deployment, or trading qualification occurred.

## Active UX and clarity objectives

| ID | Objective | Current evidence/status and remaining acceptance |
|---|---|---|
| U01 | Simplify routine entry around activity/time, guest or group, headcounts and tender. | **Partly verified locally.** Real Edge/React pass at 390px now shows no horizontal document overflow; summary tiles stack responsively and optional pricing/resource/Extras sections stay collapsed. The entry still has 19 total controls and the complete routine journey/draft preservation is unfinished. Desktop and full phone workflow, including recovery, remain to be reviewed. Evidence: [browser observations](luna-followup-evidence-2026-11-12/browser/browser-cua-observations.json). |
| U02 | Use permanent, visible, associated labels, including fields containing zero. | **Verified locally for the entry form and setup limit.** Browser inspection found 0 of 19 entry controls without an associated label/name; zero-valued setup fields have visible labels and currency is shown. Inspect recovery, optional and all setup modes before closure. |
| U03 | Replace duplicate aggregate limits with **Maximum people per session**. | **Reported implemented; independent reviewer acceptance pending.** One visible field; help explains adults plus children across bookings for the activity/date/start time, 0 = no limit. Tests cover both legacy values, either value, zero/unlimited, effective lower value, round trip and aggregate admission. SQL draft uses the same minimum positive value. Do not reinterpret old values or add a per-party limit. |
| U04 | Clear nearby wording for people, activity times, minimum participation and resource use. | **Partly verified locally.** Setup distinguishes minimum people to run from the maximum session total; the minimum-age rule is advisory; configured times are explicitly schedule groupings, not reserved sessions. More operator/recovery wording review remains. |
| U05 | Accessible dialogs and safe interaction. | **Partly verified locally.** Real browser confirmed the entry dialog, focus on Guest name, 19 named controls and an internally scrollable dialog at 390px. Automated tests cover focus trap, Escape, restoration and labels. Recheck keyboard journeys, background interaction, recovery/settle dialogs and screen-reader behavior. |
| U06 | Useful Desk, Schedule and Guest List, with honest data states. | **Partly verified locally.** Real browser confirmed the configured empty 14:00 slot, activity resource needs, preserved group notes, cancelled-party filter and a Guest List without money values. Day Use screen has stale/read-failure behavior tests. Long-data export and installed printer acceptance remain open. |

## Active resource improvements — explicitly authorized by the user

Keep the basic resource concept. Improve its meaning, availability and charging clarity; retain the activity-price/Extras charging approach for now.

| ID | Objective | Required behavior and acceptance |
|---|---|---|
| RS01 | Explain what a resource is. | **Verified locally for wording/configuration.** Resource help describes business-named spaces, vehicles/equipment and shared assets; name/type remain configurable and optional detail is outside routine capture. Existing assignment identity is retained. |
| RS02 | Distinguish **needed** from **actually reserved**. | **Partly verified locally.** Requirements are explicitly planning information; the entry request is provisional and says availability is unconfirmed. The current UI/server cannot yet show a server-confirmed allocation, and configured quantities are not allocated. |
| RS03 | Prevent conflicting assignments across Day Use and Events & Venues. | **Draft server contract; 27 isolated fixture records pass.** Shared lodge/resource identity, whole-event windows, and explicit independent windows are in [the unapplied resource SQL draft](proposed/20261111180000_day_use_shared_resource_contract.sql). The fixture covers both directions of overlap, adjacent intervals, direct whole-event updates, undersized/oversized/date-shifted custom windows, event reschedule and event-date shifts, cancellation release, rejected reactivation, cross-lodge isolation, concurrent Day Use/Event writes, concurrent event-edit/allocation, unconfigured keys, and active-resource removal. Every deployed caller, production schema, update/replay parity and broader shared-capacity/multiple-resource cases remain open. |
| RS04 | Handle incomplete/offline availability truthfully. | **Partly verified locally; server contract draft only.** Missing Day Use time/duration fails closed in isolated SQL; UI says a request is provisional and cross-page availability is not confirmed. Offline/cache/retry states and a deployed authoritative contract still require acceptance. |
| RS05 | Make inclusion and separate charging clear. | **Partly verified locally.** Browser confirms resource selection does not add a fee and use is included unless a separately priced Extra is selected. The server price/stock receipt contract is still an unapplied draft; end-to-end receipt and bill proof remains open. |
| RS06 | Preserve the shared assignment model for later real sessions. | **Limitation recorded; not solved.** Current contract permits one exclusive resource key per Day Use entry using explicit start/duration; it does not schedule one shared asset once per future session/party group. Multiple assignments, shared capacity, buffers, maintenance and real session identity remain in the next-build scope. |

**Resource release gate:** UI clarity can be verified locally, but shared availability is not complete until actual atomic server contracts and cross-page concurrency/replay tests pass. Keep new server work in explicitly unapplied drafts until separately qualified; do not deploy to satisfy this checklist.

## Active audit remediation and financial truth

These remain part of Luna's task; new label/resource requests do not replace them. Detailed origins: [initial verification](INDEPENDENT_VERIFICATION_2026-11-11.md), [review of Luna's first pass](LUNA_INDEPENDENT_REVIEW_2026-11-11.md), [Luna report](LUNA_REMEDIATION_REPORT_2026-11-11.md).

| ID | Objective and linked findings | State/acceptance |
|---|---|---|
| A01 | Authorization, tenancy, role/grants and setup concurrency — original F01/F02; R07/R08. | **Draft contracts; isolated partial acceptance.** First-create and same-revision config races each elect one winner; unauthorized save and cross-lodge/role writes fail closed. Client roles cannot execute internal helpers. Live callers, deployment, owner review and broader JSON validation remain open. |
| A02 | Durable original financial intent — R01/R03. | **Partly verified locally.** Marker flush failure prevents queue dispatch; unknown transport cannot be cleared to desk tender. Two fresh-process interruption points recover using the same charge ID, with no duplicate estimate. Filesystem/device power-loss qualification, profile-loss recovery and full receipt reconciliation remain open. |
| A03 | One receivable owner and safe ambiguous recovery — original F04/F05; R02. | **Partly verified locally.** Deposit plus booking charge and desk settlement guards remain tested. Ambiguous transport is `unknown`, prompts a ledger check and blocks tender reassignment/clearing. Authoritative receipt reconciliation/void flow across real profile/cache boundaries and PWA/SQL reports is not qualified. |
| A04 | Complete create/replay identity and stock effects — R04/R05. | **Partly verified locally and in draft SQL.** Isolated tests cover exact full-slot replay, changed financial/status/hourly/duration fields, concurrent same-ID replay, update receipt payload reuse, insufficient-stock rollback, delete reversal once, and original inventory cost after catalogue cost changes. Legacy movement-cost fallback, every payload field, deployed RPC and all callers remain open. |
| A05 | Complete queued charge lifecycle — R06. | **Partly verified locally.** Real processSyncQueue replay completed entry, booking charge and tender update. Both operations are saved in one durable queue snapshot; fresh-process interruption before/after it, legacy parent-only repair, duplicate estimate prevention and dead-letter blocking are covered. N06 tombstones now park the create, block queued charge/tender descendants after restart, stop the renderer’s charge continuation, and remain visible as financial sync risk; the PWA’s legacy queue executor also parks the receipt for ledger review. Manual recovery resolution, cross-profile recovery and hardware power-loss qualification remain open. |
| A06 | Server availability/rules and inventory conservation — original F06/F07; R08. | **Draft server contract; 27 isolated fixture records.** Tests cover slot/resource concurrency, current closure/season/operating-day/archive rules on reopen, removed saved keys, config edit serialization, auth/grants, insufficient-stock rollback, server inventory cost and original-cost reversal. Drafts remain unapplied; live schema, every caller and owner/independent review remain open. |
| A07 | Reconcile Day Use, booking charges and reports once — original F09. | **Local projection corrected; authoritative contract open.** Desktop, Manager PWA and detail insights share a conservative value estimate; cancelled rows leave operational counts, booking-owned and unresolved tender states are excluded, and labels state values are not cash collected. SQL reports still sum Day Use totals; ledger provenance, cross-period reconciliation and exported/server report verification remain open. |
| A08 | Qualify setup/save/filter/status/print/error behavior — original F10–F14. | **Partly verified locally.** Preserve repaired save, custom activity text, configuration response handling, archive/edit, guest counts and rule acknowledgement. Recheck after changes and add meaningful failure paths; supported edits must not use delete-and-recreate financial records. |
| A09 | Honest meaningful evidence and scope — original F15/R10. | **Partly verified locally.** Actual React/DOM inspected in Edge at desktop and 390px with synthetic IPC. Latest Day Use suite 205/205, PWA boundary suite 9/9, Day Use/main/renderer/Manager typechecks and Lodge/Manager builds pass. Installed signed-in acceptance, live report truth, physical printer and independent reviewer disposition remain open. |
| A10 | Execute corrected draft server contracts on an isolated fixture database. | **27 isolated fixture records passed; independent re-review remains open.** The authority, config-CAS and shared-resource drafts installed on nonce-named loopback PostgreSQL 17.6. Exact results, input source hashes, identity and cluster retirement: [results](luna-followup-evidence-2026-11-12/pg-1794526108387-2866b0c02f-8EFU4w/results.json), [sources](luna-followup-evidence-2026-11-12/pg-1794526108387-2866b0c02f-8EFU4w/source-manifest.json), [identity](luna-followup-evidence-2026-11-12/pg-1794526108387-2866b0c02f-8EFU4w/identity.json), [retirement](luna-followup-evidence-2026-11-12/pg-1794526108387-2866b0c02f-8EFU4w/retired.json). Live schema/deployment and independent acceptance remain open. |

## Independent reviewer disposition — 12 November 2026

See [the independent review](INDEPENDENT_VERIFICATION_2026-11-12.md). The reviewer reproduced 194 passing tests, scoped checks, both builds and all 20 selected SQL cases. Additional executed probes reproduced four draft-contract defects: **N01** incorrect repository inventory-cost column (A06/A10), **N02** create-after-delete replay consuming stock again (A04/A06), **N03** mixed name/key activity identity exceeding capacity (A01/A06), and **N04** end-only event extension retaining the old resource window (RS03/A06). **N05** identifies a remaining client archive/replay guard issue by source review (A04).

These items remain **Active**, regardless of earlier partial local acceptance rows. Luna must add the exact counterexamples, implement the fixes and report their results. P01 fallback catalogue review, A07 authoritative SQL reconciliation, actual callers, live schema and installed/signed-in acceptance also remain open. Do not reinterpret the existing 20 fixture passes as complete database or release qualification. No live migration/deployment is authorized by this review.

The reviewer also reran real React/Edge checks: pricing labels and one maximum-people control/help are locally verified, as are provisional resource wording, entry Tab/Escape behavior, save/filter/setup and Guest List notes. [Browser evidence](independent-evidence-2026-11-12/browser/observations.json) records the component hash and synthetic-IPC boundary. U01/U05/U06 and deployed RS02–RS04 remain partial; this is not installed/signed-in or full accessibility acceptance.

## Independent reviewer disposition — 13 November 2026

See [the follow-up review](INDEPENDENT_VERIFICATION_2026-11-13.md). The reviewer reproduced **199 passing Day Use tests**, scoped checks and all **24 isolated SQL cases**. N01–N05 and the empty fresh catalogue are corrected at the tested boundaries. Two integration findings remain **Active**: **N06** the main writer drops the authoritative deleted-create flag, caches an active row and exposes the normal charge continuation path (A03–A05/A08); **N07** initial event resource assignments can use a partial interval despite the declared whole-event policy used on later edits (RS03/A06/A10). Added independent probes reproduce both.

Luna must add caller/queue lifecycle and initial-allocation tests, implement consistent contracts and report their results. These are local/draft findings; no live migration, deployment or customer-state change is authorized. All previously acknowledged reporting, actual-caller, live-schema and installed/signed-in gates remain open.

## Requirements retained for the next build

Full detail and page ownership remain in [CONFIGURABLE_HOSPITALITY_NEXT_BUILD.md](../CONFIGURABLE_HOSPITALITY_NEXT_BUILD.md). These are tracked so they are not lost; this checklist does **not** silently turn every future capability into today's repair scope.

| ID | Requirement retained | Owner/integration | Status |
|---|---|---|---|
| C01 | Real dated activity sessions; selectable recurring/ad-hoc times; seats per session and distinct simultaneous sessions. | Day Use; event allocations; shared server availability. | Recorded for next build; accurate capacity protection is already required for active repairs. |
| C02 | Multiple business-named staff/space/equipment assignments; quantities/shared-exclusive use, preparation buffers and unavailable/maintenance periods; daily assignment view. | Shared resources/staff; Day Use; Events & Venues. | RS01–RS05 now active; broader scheduling/quantity features retained for sequencing. |
| C03 | Business-defined prices and rules: minimum/private price, age/eligibility, accompanying adults, open days/hours, seasons/closures; hard rule versus advisory with authorized override evidence. | Setup; Day Use; Events; public eligibility later. | Existing rule correctness is active; extended models remain recorded. Confirm actual business policies before tenant configuration. |
| C04 | Fast group entry, organization/contact, adults/children or configured categories, optional participant lists/subgroups, attendance and per-session manifests/Guest Lists. | Customers; Day Use; Events; printing. | Existing one-group capture/notes and list correctness active; richer group/programme workflow recorded. No mandatory school-only schema. |
| C05 | Link activities to stays/events/customers; allocate a subset of event attendees; included versus extra services; one agreed invoice and payer, no duplicate charge. | Day Use; Events; Bookings; Customers; Quotations/Invoices; POS/Inventory. | Room-charge repair active; full connected packages/itineraries recorded. |
| C06 | Enquiry/quote/hold/confirmed/attendance states; supported change/reschedule/cancel/refund and exact recovery. | All applicable booking/payment pages and shared allocations. | Safe current transitions/recovery active; expanded state/workflow recorded. |
| C07 | Configurable whole-unit/room/site/group/shared-space/bed allocation; optional whole-camp/property package with parent/child exclusivity. | Bookings; accommodation setup; Housekeeping; invoices. | Recorded; confirm whole-space/quota/individual-bed sale model before implementation. Existing multi-room selection is not a whole-camp product. Ordinary chalets/campsites may be tenant setup rather than new code. |
| C08 | Joined reporting, simple operation and complete cross-surface acceptance. | Desktop; approved Manager PWA; public site later; offline replay; reports. | Current UI/reporting fixes active; extend only with qualified shared contracts. |

## Candidates requiring a separate decision

- Memberships: validity, renewal, entry benefits and customer rates.
- Donations/sponsorship: payer, purpose, receipting/accounting policy and reporting.
- Structured education/programmes: recurring groups, itinerary, documents/teacher packs where selected; use generic optional concepts.
- Corporate/school/tour-operator credit accounts: approved payer, terms, limits, statements and collection; distinct from room charging and prepayments.
- Manager PWA creation/check-in: current Day Use view-only boundary remains until explicitly changed; old queue plumbing does not authorize new writes.
- Public online sales: date/session/places selection, authoritative price/eligibility, payment/hold/confirmation/cancellation; qualify shared contracts first.
- Whole-camp/property one-product pricing: confirm sale model; existing multi-room booking is already a separate option.
- User limits/licensing and customer staffing are commercial/setup decisions, not an automatic code expansion.

## Benchmark and evidence coverage

[Mokolodi service research](../../research/MOKOLODI_SERVICE_BENCHMARK_2026-11-11.md) records 50 service/variant/facility/programme entries with source confidence and inaccessible-page gaps. Keep benchmark coverage tied to generic requirements and revisit flagged details before customer setup. It is not proof that every current service/rule/rate is known or independently confirmed. No external enquiry or customer-specific setup was authorized.

Retain the earlier B01–B10 scenarios in the requirements record: last places, shared staff/assets, meeting plus subset activity, large group/accompanying adults, staying guest activity charge, shared accommodation, parent/child whole-area package, meals/activity inclusions, deposited change/cancel and a different business using the same product. Passing evidence must identify the actual caller and authority.

## Reporting and completion discipline

1. Luna updates this checklist and its remediation report when each item changes; report against IDs so small wording requests cannot displace earlier financial work.
2. Every handoff lists completed items with evidence, open items and concrete next action/blocker, and separate server/live/deployment status. A stop after a partial pass is not completion.
3. The reviewer records independent acceptance; Luna's claim alone is not reviewer sign-off. Preserve original audit/probe evidence and use new evidence paths for subsequent changes.
4. Preserve unrelated work and active Events/Bar/public-site edits. No blanket staging/reset, mixed commit/push or live database/deployment changes. Follow repository commit rules only for safe, focused work when applicable; do not include others' changes.
5. Current release disposition remains **NO-GO for customer trading** until required authoritative contracts, reconciliation and installed/signed-in acceptance pass. Documentation and local tests do not prove deployment.

No Bar manual update required for this checklist. Any implementation that actually affects Bar workflows must separately perform the manual-impact assessment required by AGENTS.md.

## 12 November follow-up — independent counterexamples

This addendum supersedes the prior A04/A06/A10 case counts but does not close these objectives. The reviewer’s exact evidence remains in [independent verification](INDEPENDENT_VERIFICATION_2026-11-12.md). Current implementation evidence is in the [remediation report](LUNA_REMEDIATION_REPORT_2026-11-12.md) and isolated fixture run [results](luna-followup-evidence-2026-11-12/pg-1794473235182-22d938bb16-mT2TgW/results.json).

- **P01:** fresh Day Use defaults now contain no bundled activities/resources. Explicit saved tenant catalogues and archived records remain readable. Broader configurable product audit remains open.
- **A04:** exact create replay after deletion returns an immutable deleted receipt and cannot resurrect the entry or consume stock. The disposable test also rejects changed payload reuse after deletion.
- **A06:** saved name-only and keyed inputs resolve to the same saved activity capacity identity; both orderings and concurrent mixed attempts are covered. Event allocations follow the whole event window, including end changes; overlapping extension is rejected atomically. Draft stock cost uses the schema field `latest_unit_cost`.
- **A10:** the corrected three SQL drafts installed on a nonce-named disposable PostgreSQL 17.6 cluster and **23 cases passed**. The cluster stopped and its data directory was removed. This is not linked-schema, live deployment or customer acceptance.
- Client **N05:** an exact online create replay after archive still calls the server idempotency contract; changed payload reuse remains rejected.
- `npm.cmd run test:day-use` passed **199/199**; `typecheck:day-use`, `typecheck:main`, Manager PWA build and lodge build passed.
- Overall status remains **active / NO-GO** pending independent re-review, database-owner review, caller/report reconciliation, linked schema verification and normal deployment gates. No live database or customer state was changed.

## 13 November race follow-up

The added concurrent exact-create-replay versus delete case passed on isolated PostgreSQL 17.6. Both requests completed; the final entry is absent, create receipt is tombstoned, and stock movements contain one consumption plus one reversal. The latest corrected fixture run has **24 passing cases**: [results](luna-followup-evidence-2026-11-12/pg-1794521428606-d650f08a1c-nXwwtI/results.json), [source hashes](luna-followup-evidence-2026-11-12/pg-1794521428606-d650f08a1c-nXwwtI/source-manifest.json), [identity](luna-followup-evidence-2026-11-12/pg-1794521428606-d650f08a1c-nXwwtI/identity.json), and [retirement](luna-followup-evidence-2026-11-12/pg-1794521428606-d650f08a1c-nXwwtI/retired.json). SQL remains unapplied; independent re-review and production qualification remain open. **NO-GO** remains.

## 13 November N06/N07 implementation follow-up

The initial reviewer identified N06 (deleted-create receipt dropped by the main writer, permitting stale active cache state and a charge continuation) and N07 (partial event-resource windows not reconciled under the declared whole-event rule). Both are addressed locally; independent disposition is still pending.

- N06: Desktop online create returns the authoritative tombstone without stock, cache-row, or activity-log side effects. The rendered form stops before booking charge/tender continuation and tells the operator to review Sync and the booking ledger. Restart replay dead-letters the create for manual review and blocks dependent charge and tender operations through the dependency graph. System Health marks it as financial risk and suppresses the row-level retry action; Desktop bulk and targeted retry also leave this specific tombstone parked. Manager PWA has no active Day Use create screen; its legacy queue executor now retains tombstone receipts as manual-review items and does not reissue the RPC on later flushes.
- N07: Event allocations now distinguish `whole_event` from `independent`. Existing exact full-span rows backfill to `whole_event`; existing custom windows remain unchanged and `independent`. Explicit RPC windows are preserved, whole-event inserts/updates must match the event span, independent windows move by the event start/date delta while preserving duration, and the guard runs when only the mode changes. The current Conference renderer sends resource keys without times, so those new allocations use the complete event window. Existing server RPC custom-time inputs remain supported.
- Verification: `node --test tests/day-use-*.test.mjs` passed **205/205**; `node --test tests/manager-l01-boundary-behavior.test.mjs` passed **9/9**; `typecheck:day-use`, `typecheck:main`, `typecheck:renderer`, `typecheck:manager`, `build`, and `manager:build` passed. The isolated PostgreSQL 17.6 fixture recorded **27/27** passing cases: [results](luna-followup-evidence-2026-11-12/pg-1794526108387-2866b0c02f-8EFU4w/results.json), [source hashes](luna-followup-evidence-2026-11-12/pg-1794526108387-2866b0c02f-8EFU4w/source-manifest.json), [identity](luna-followup-evidence-2026-11-12/pg-1794526108387-2866b0c02f-8EFU4w/identity.json), and [retirement](luna-followup-evidence-2026-11-12/pg-1794526108387-2866b0c02f-8EFU4w/retired.json). The cluster stopped and its data directory was removed.
- Still open: independent code review, linked production schema/grants and deployment verification, database-owner approval, update/delete/replay parity for every Events & Venues caller, shared-capacity and multiple-resource models, and actual signed-in/installed acceptance. The A07 SQL/report reconciliation is being handled separately. No live database, customer setup, or deployment was changed; **NO-GO** remains. No Bar manual update is required because these changes do not affect Bar workflows.
