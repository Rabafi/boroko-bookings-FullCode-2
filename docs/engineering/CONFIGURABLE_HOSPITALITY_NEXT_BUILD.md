# Configurable hospitality — requirements for the next build

Recorded: **11 November 2026, Africa/Gaborone**, from the user's explicit product direction.
Evidence: [Mokolodi service benchmark](../research/MOKOLODI_SERVICE_BENCHMARK_2026-11-11.md).
Earlier source audit: [Day Use audit](day-use/AUDIT_2026-11-11.md).

## Product direction to preserve

Build a general hospitality system that a business can configure to run its own offerings.
Use Mokolodi as a demanding benchmark, alongside other business types. Its activity, venue,
accommodation and programme names belong to that business's data, not the application design.

The user explicitly does not want customer-branded pages, wildlife-specific presets, fixed
service catalogues, required guide/vehicle concepts, or assumptions that restrict the app to
reserves, safaris, schools or conference businesses. In particular, **do not ship “Rhino Tracking”
as a built-in activity preset**. A business can create that name as its own saved template.

Configuration must control both naming and behavior. Renaming a room does not create shared-bed
availability; renaming a resource does not create conflict-safe staff/equipment scheduling.

Provide general concepts such as **Activity, Session, Space, Accommodation, Resource, Staff,
Group, Package, Customer and Invoice**. Enable optional detail only when the business needs it.
Existing industry-shaped legacy storage fields require compatibility, not a rushed data rename.

## Which pages should own the work?

These are responsibilities and integration requirements; not a declaration that everything is
already implemented or approval to add all candidate modules immediately.

| Area | Primary responsibility | Connections to preserve |
|---|---|---|
| **Day Use** (possible future label: Activities & Day Use; naming not decided) | Activity catalogue, dated sessions, party bookings, available places, check-in and activity Guest Lists | Event/stay/customer links; staff/resources; authoritative charges and receipts |
| **Events & Venues** — existing Lodge event flow | Function organizer, venue/time reservation, headcount, quoted services, preparation and combined itinerary | Activity session allocations, selected accommodation, meals, resources, one agreed bill |
| **Bookings** | Whole-unit/room/site stays; groups of units; appropriate shared-occupancy allocation; optional exclusive-parent package | Customer, event, activity and invoice relationships; housekeeping and maintenance |
| **Customers** | Person/organization, lead contact, participant-versus-payer identity, linked history | Stays, groups, functions, membership and any approved credit contract |
| **Quotations / Booking Invoices / payment paths** | Agreed components and prices, deposits, collection/allocation, refunds, statements and corrections | One authoritative source per charge/payment; consolidated presentation without duplicate cash |
| **POS / Inventory** | Meals, beverages, retail, extras, preparation/issue and stock movements | Event/package inclusions and authorized booking charges; no duplicate sales/stock effects |
| **Resources / Staff scheduling** | Shared availability for named equipment, staff and spaces, with interval conflicts and unavailable periods | Day Use, Events & Venues, maintenance and applicable staff schedules; UI home to be decided |
| **Reports** | Collections, recognition, receivables, attendance and resource utilization, with honest data completeness | All source ledgers; posted versus pending state; same inclusion rules across surfaces |
| **Manager PWA / public site** | Approved mobile visibility and later explicitly authorized booking/check-in/sales | Same server contracts and capacities; device queue limits and access controls |
| **Optional capabilities** | Memberships, sponsorship/donations and structured programmes if selected | Existing Customers/receipts/scheduling first; no automatic separate page for every service |

Do not merge the two desk workflows into a large universal form. Do not substitute the separate
Hotel Venue Management page for the current Lodge Events & Venues flow. Ordinary multi-room
accommodation remains an accommodation booking even when several units share one invoice.

## Core reusable capabilities to build or complete next

### C01 — Activity configuration and dated sessions

- Customer-owned names, descriptions and saved templates, with safe create/edit/archive/restore.
- Optional recurring start times generate/select real dated sessions; retain a deliberate ad-hoc
  path for businesses that need it. No globally fixed departure vocabulary or timetable.
- Each session has its own identity, time window, status and confirmed capacity. Multiple sessions
  at the same time must be distinguishable; a text time alone is insufficient.
- Availability includes event allocations and ordinary parties in the same count. Server-authoritative
  concurrency checks protect the last places; cancelled/changed entries release or revalidate places.
- Offline entries remain explicitly provisional unless an approved quota/reservation design can
  guarantee capacity. A cache estimate is not a confirmed place.

### C02 — Shared resources and staff assignments

- Permit multiple named staff/equipment/space assignments to a session or function. Each business
  chooses its names and optional resource types. Do not require wildlife roles or transport assets.
- Support resource quantity/capacity, preparation/cleanup buffers and unavailable/maintenance periods.
- Prevent overlapping assignments across both pages, including cancelled-entry reactivation,
  rescheduling and exclusive use. Resource needs and actual allocations are different states.
- Offer one clear daily assignment view without adding unrelated operational-compliance modules.

### C03 — Rules and pricing that match the configured service

- Optional minimum/maximum participants, age bands/eligibility, accompanying-adult conditions,
  open days, operating windows, seasons and one-off closures.
- Distinguish hard requirements from advisories; server-enforce hard requirements and record any
  authorized override with actor/reason. Customer-approved rules are required before configuration.
- Define a minimum per party versus minimum across a session explicitly.
- Support per-person, flat, hourly and package rates; category rates, optional inclusions and
  agreed small-party/private prices where needed. Store the selected price/version on the booking.
- Support effective dates and exceptions without changing the prices/history of earlier bookings.
  Do not copy public third-party tariffs into app defaults or treat free-text labels as price authority.

### C04 — Group capture and attendance

- One group/organization/contact with configurable participant counts; optional named participants.
- Optional accompanying contacts, subgroup allocation, relevant notes and consent/document references
  only where the business needs them. A fixed school-only schema is not the generic model.
- Allocate the appropriate subset to an activity: a 25-person event can book 12 activity places.
- Produce a session/date/activity Guest List and practical attendance/check-in/out states. Preserve
  important notes and accurate active/cancelled counts; export/printing needs long-data verification.
- Keep financial details out of the standard operational list. Any payment-status view for authorized
  desk staff must be separately permissioned and justified; do not expose balances to every operator.

### C05 — Connected activities, events, stays and billing

- Add an activity booking from an event or stay without recapturing the party. Persist authoritative
  links and consume the same session/resources. One entity owns the charge; other pages show it.
- Combine venue, accommodation, meal and activity components in a customer-owned package or quote.
  Define inclusions and extra charges so package components are not charged again at the desk/POS.
- Distinguish participant, organizer and payer. One organization can pay centrally; optional personal
  extras can be charged to the appropriate guest through supported contracts.
- Repair/qualify room-booking activity charging before expanding it. Deposits must transfer or remain
  correctly allocated; no separate Day Use collection may duplicate a booking-owned receivable.
- Corporate credit terms are a separate scoped capability from room charging and customer prepayments.
  Confirm the need, authorization, credit policy, statements and collection before building it.
- Financial changes require atomic server commands, payload-validated idempotency, durable original
  intents, ledger/audit trails and reconciliation. Queued/uncertain is never silently posted/collected.

### C06 — Changes, holds, cancellations and recovery

- Distinguish enquiry, quote, expiring hold, confirmed reservation and attendance. Define which states
  consume capacity and the deposit/expiry policy; quotes must not hold resources indefinitely.
- Supported changes to date, session, party count and selected services recheck all affected capacity,
  staff, prices and financial consequences together. No delete-and-recreate edit workaround.
- Cancellation/reversal releases appropriate resources and reverses only the applicable money/stock
  effects. Preserve issued/consumed-item policy, original records and who authorized the change.
- Persist stable operation IDs and exact envelopes through timeout, restart and replay. Provide
  actionable recovery and authoritative receipt lookup; profile loss must not lose the source link.

### C07 — Accommodation models beyond a room label

- Determine whether existing unit/campsite configuration covers each verified requirement before
  adding code. Maintain whole-unit, grouped-unit and existing accommodation semantics.
- For shared accommodation, confirm whether the business sells a whole group space, occupancy quota,
  specific beds or a combination. Implement the required allocation model; do not infer retail bed
  booking solely because a website mentions dormitories.
- If individual-bed sales are required, bed availability, group allocation, accompanying adults and
  shared-room restrictions need real server contracts and appropriate housekeeping behavior.
- A whole-property/camp package and its child units must share one availability model. A parent sale
  blocks the applicable children and vice versa. Names, unit counts and package price are configuration.

### C08 — Simple operation and joined reporting

- One global date, clear Desk/Schedule/Guest List views and fast entry with a persistent total/Save.
  Optional pricing/resource/rule details should not overwhelm routine activity entry.
- Show real loading, empty, failed, stale and provisional states; accessible dialogs and labeled
  controls; clear actions after success/failure. Preserve drafts and the last valid configuration.
- Report value, cash, deposits, receivables, refunds and attendance separately. An operational
  headcount or posted payment marker is not a revenue-recognition policy.
- Reconcile server reports, desktop details/exports and PWA; qualify installed workflows, not only
  isolated source/render tests. Keep customer-specific names entirely out of product code/defaults.

## Optional candidates captured for later decisions

| Candidate | Generic scope | Decision before implementation |
|---|---|---|
| Memberships | Business-defined programme, eligible people, validity, renewal and benefits | Confirm commercial need and access/redemption rules; not staff authentication membership |
| Donations / sponsorship | Donor/payer, designated purpose, receipt, optional renewal and reporting | Confirm receipt/accounting policy; not a normal taxable sale or customer-credit deposit by assumption |
| Structured programmes | Recurring dates, groups, attendance, itinerary, documents and optional accommodation | Confirm demand beyond existing activity/event/group tools; no required school/curriculum terminology |
| Corporate credit accounts | Approved organization payer, terms, limits, statements and collection | Confirm need; design distinct authority and ledger contract |
| Mobile booking/check-in | Capability-gated actions on phones/tablets | Current Day Use PWA view-only decision remains until explicitly changed; an old queue branch is not approval |
| Public online selling | Date/session/quantity selection and supported payment/confirmation | Only after server capacity, pricing, eligibility, holds, payment idempotency and cancellation are qualified |
| Whole-area accommodation package | Customer-named parent product with linked units and price | Confirm sale model; existing multi-room selection is not proof of parent/child exclusivity |

## Benchmark scenarios and affected pages

All names/counts below are **synthetic acceptance examples**, except where the research separately
identifies published capacities. Passing these is future evidence, not an achievement claimed here.

| Scenario | What must be demonstrable | Pages affected |
|---|---|---|
| B01 — Scheduled activity near capacity | Two operators try the last places; event/desk bookings share capacity; retries cannot duplicate | Day Use; Events & Venues; server/replay |
| B02 — Staff and equipment conflict | Two simultaneous sessions need one resource/person; conflict is explained and blocked | Day Use; Events & Venues; Resources/Staff |
| B03 — 25-person meeting plus 12 activity participants | Venue, meals and the 12 places are linked; organizer sees one agreed bill | Events & Venues; Day Use; Customers; Quotations; Invoices; POS |
| B04 — 60 participants with accompanying adults | One group capture, optional subgroups, shared accommodation allocation and meal/activity counts | Customers; Bookings; Day Use; Events & Venues; Invoices |
| B05 — Activity purchased by a staying guest | One booking charge, correct deposit/receivable owner, no second desk collection, safe timeout/restart | Day Use; Bookings; Invoices; Reports; replay |
| B06 — Shared accommodation | Business can configure the confirmed whole-space/quota/bed model; allocation does not exceed capacity | Bookings; unit setup; Housekeeping; Invoices |
| B07 — Whole-area package | Reserving parent prevents child sale, and child booking prevents conflicting parent sale | Bookings; Quotations; Invoices |
| B08 — Meal/activity package | Included components schedule/issue correctly; extra items charge once and stock is auditable | Events & Venues; Day Use; POS; Inventory; Invoices |
| B09 — Change/cancel after deposit | Resources release/reallocate correctly; payment history and refunds reconcile | All applicable booking/payment pages; Reports |
| B10 — Same app, different business | A training centre configures workshops, rooms and shared lodging without code changes or wildlife defaults | All selected features; setup and default-data review |

## Current implementation caveat and order

The earlier audit is a dated snapshot. During this discussion the working copy changed, including
Day Use rule editors, schedule behavior, charge-state handling and targeted typecheck/test files.
Some requirements have partial implementations. This document **does not re-certify them**, call
them all missing, or overwrite another engineer's active work. Revalidate current source, migrations,
real caller contracts and test results before choosing the next code change.

Recommended dependency order for the next work:

1. Revalidate and close remaining financial/security/stock/retry blockers; confirm customer policies.
2. Complete C01–C03 together: sessions, shared allocations, rules and pricing are one booking contract.
3. Complete group operations and connected event/stay billing, changes/recovery and accommodation
   allocation where the confirmed requirements justify it (C04–C07).
4. Apply C08 throughout. Qualify concurrent/offline/error/printing/accessibility and installed behavior.
5. Select optional modules explicitly; extend mobile/public sales only after the shared contracts pass.

No feature is complete merely because its label or helper exists. Before release require atomicity,
server authorization and tenant/outlet isolation, idempotent replay, safe recovery, consistent reports,
focused behavior tests and accurate deployment evidence under `AGENTS.md` and the release runbook.

This request authorizes recording requirements and research. It does not deploy, commission,
configure a customer tenant, send enquiries or silently begin every optional module. No Bar manual
update required: documentation of future cross-product requirements only; future Bar-facing changes
must separately assess and update the approved customer guides as required.
