# Mokolodi Lodge Day Use — plan, achieved, missing

Last updated: 2026-11-11 (after the day-use audit remediation)
Status: **local, uncommitted implementation. No Supabase change applied, no release, no push.**
Release verdict: **still NO-GO for customer trading.** The audit
[`docs/engineering/day-use/AUDIT_2026-11-11.md`](engineering/day-use/AUDIT_2026-11-11.md)
rated the work a development prototype; this round fixed the code-level
blockers and financial defects it found, but several server-side and
acceptance gaps remain open. See section 6.
Audience: handoff to another model or engineer. Read this with `AGENTS.md`, the
top entry in `PROJECT_STATE.md`, and `docs/ARCHITECTURE.md`.

---

## If you are an agent picking this up

1. The target is the **lodge desktop app** (`lodge-camp`), not HotelOS or POS-only.
2. The customer is **Mokolodi Nature Reserve**. A "first working version" message was sent and a
   walkthrough was offered. It was **not** presented as a live deployment.
3. The Day Use work is in the working tree only. `git status` also contains unrelated mixed-tree
   changes. Never `git add -A`; stage only the Day Use files listed in section 8.
4. Do not claim live verification, a printed PDF, server-side rule enforcement, or deployment.
   Section 6 lists exactly what is unproven.
5. Keep all customer-facing wording industry-neutral. No safari/travel terms such as "departure" or
   "manifest"; activities are free text, never a hard-coded safari catalogue.
6. The audit is the source of truth for what is broken. Section 5 maps each of its 15 findings to
   what was changed and what is still open.

---

## 1. Commercial context

- Product: `lodge-camp` desktop application for a lodge/reserve front desk.
- Buyer: Mokolodi Nature Reserve (Botswana).
- Commercial shape: sell the lodge app around a **generic, customer-configurable Day Use desk**,
  with the rest of the lodge operations available as the surrounding product.
- Messages already sent: a first-working-version note plus an offer to walk through the Day Use
  desk. Nothing was described as live or deployed.
- Their public website lists services such as game drives, rhino/giraffe tracking, a reptile park,
  bush braais, cycling/hiking, school day visits and conference rooms. These were used only to
  sanity-check that the generic model fits. **They are not coded into the product.** Mokolodi
  configures their own activity names and resources.

---

## 2. Product decisions that must not be undone

- **Industry-neutral language.** No "safari", "departure", "manifest", guide, vehicle or route
  concepts in labels, data or defaults.
- **Free-text activities.** Activity names live in `template_name`. The legacy storage bucket
  (`activity_type` = `pool | facility | braai | mixed`) is an internal reporting/detail field, not
  a product taxonomy. The UI does not ask the operator to pick a safari-shaped activity type.
- **No hard-coded catalogue.** Starter activities and resources are editable defaults, not fixed
  products. The current starters are generic: Pool Access, Facility Access, Braai / Barbecue,
  Workspace / Meeting Corner, with Gazebo 1, Gazebo 2, Braai Stand 1 and Picnic Table 1.
- **Reusable primitives, not customer one-offs.** A missing capability is modelled as configurable
  rules/fields that any lodge can use, not as a Mokolodi-only screen.
- **PWA Day Use stays view-only.** The Manager PWA shows the day's entries but explicitly directs
  staff to the front desk to add/remove walk-ins.
- **Operations Compliance is out of scope.**
- **No standalone Folios page.** Booking charges are inspected in Bookings → Charges.
- **Financial truth stays server-authoritative.** Never write `bookings.amount_paid` or author
  `payment_status` in the renderer. Day Use money is either a normal tender or a booking charge
  posted through the existing charge RPC.

---

## 3. Planned P1 scope and status after the audit round

| Capability | Status | Notes |
| --- | --- | --- |
| Configurable activities (name, description, pricing) | Done | Free text, edit / archive / restore, duplicate and limit validation. |
| Configurable resources | Done | Editable names/types; no fixed resource catalogue. |
| Pricing modes: per person, flat, hourly, package | Done | Existing pricing engine reused; totals computed in the main process. |
| Extras and bundled extras | Done | Per-activity bundled extras; entry-level extras; deposit/balance. |
| Capacity per time slot | Done, desktop-side | Capacity is per activity + normalised start time; the lower of `max_participants` and `capacity_per_slot` wins; filling a slot exactly is allowed. Still **not** enforced by the server (section 6). |
| Minimum / maximum participants | Done | Maximum is hard; below-minimum needs an explicit, recorded "save as a private booking" acknowledgement. |
| Minimum age | Done, advisory | Warning only; it does not block the entry. |
| Closed weekdays, seasons, one-off dates | Done | `operating_days`, season start/end, `closed_dates`; an empty open-day list means closed. All three are now editable in Activity Setup. |
| Resources needed per activity | Done | `resource_needs` with quantity, shown in setup and schedule; plus a same-resource/same-time conflict check for the entry's assigned resource. |
| Daily Schedule | Done | Grouped by activity and slot; configured slot times appear before the first booking; slots are sorted and a slot without a time is labelled. |
| Printable Guest List | Done in code; unverified on a real printer | Parties, guest counts and no money columns. Cancelled parties are excluded by default and counted separately; the operator's notes are preserved. |
| Charge to booking | Done with durable recovery | Charges via the existing booking-charge RPC with a stable idempotency key. Queued, failed, posted and entry-update-failed are now distinct states. |
| Group fast entry | Done | One row with a group name; the name is stored as the first `notes` line (`Group: <name>`), not a structured column. |
| PWA Day Use view-only | Done by design | View-only copy and read query; no mutations. |
| Full day-use entry edit | Deferred | `update_pool_day_use` supports only `status`, `payment_method` and `settle_balance`. Editing date/activity/guests/pricing would need a new RPC contract. |
| Server-side capacity/rule enforcement | Missing | Proposed in `docs/engineering/day-use/proposed/`, never applied or run. |
| Online activity booking, memberships, donations, school module, activity yield reports | Not started (P2) | Explicitly outside this round. |

---

## 4. What is implemented

### 4.1 Configuration and validation

- Shared config/normalisation: `src/shared/dayUseConfig.js`.
  - Activity templates, resources, pricing modes, extras, bundled extras, deposits.
  - Rules: `capacity_per_slot`, `min_participants`, `max_participants`, `min_age`,
    `operating_days`, season start/end, `closed_dates`, `resource_needs`, usual start times.
  - `evaluateDayUseSlotRules` makes capacity and maximum per **time slot**; the lower bound wins.
- Main config persistence: `src/main/domains/dayUseConfig.js`.
  - Reads/writes the per-lodge `day_use_config` row (templates + resources).
  - Setup saves are **online-only**: offline they fail closed with "Activity setup needs an
    internet connection. Nothing was saved"; there is no device-only success claim.
  - Setup saves now carry `expected_updated_at`, so a whole-list save from a second terminal
    cannot silently overwrite the first (the check is a read-then-write, not a locked write).
- Main entry validation: `src/main/domains/pool.js`.
  - Negative and over-limit pricing rejected; totals computed and reconciled.
  - Archived activities rejected on add.
  - Slot capacity and resource conflict checked against the same date's entries before the entry is
    written (online: server read **plus locally queued creates**; offline: local cache).
  - `capacityUnverified` is surfaced to the operator when the saved activity cannot be resolved.
  - Advisory rule warnings (minimum party size, minimum age) block the save until the operator
    acknowledges them; the acknowledgement is bound to that activity, date and party size.

### 4.2 Activity setup screen (rebuilt after F10)

- The draft now carries `operating_days`, `season_start`, `season_end`, `usual_start_times` and
  `archived`, so validation tests the operator's real choice instead of a missing field.
- Open days, season dates and usual start times have editors; a new activity opens with every day
  selected.
- Every activity has **Edit**, **Archive** and **Restore** controls, plus a delete with an inline
  confirmation (no native dialog).
- The save path unwraps the `{data, meta}` response from `dayuse:saveConfig`. Reading
  `saved.templates` directly used to empty the visible lists after a successful save.
- The save message is rendered next to the activity card, not only in the Resources card.

### 4.3 Charge-to-booking contract

- The charge is posted through `window.api.charges.add` → `charges:add` → `db.addBookingCharge` →
  the `add_booking_charge` Supabase RPC online, or the existing offline queue with the same payload
  and key.
- **Intent envelope**: `buildDayUseChargeIntent` produces the whole financial intent (description,
  category, quantity, unit price, outlet, `dayuse-charge:<entryId>` key, `dayuse-<entryId>`
  dependency and the pinned booking revision). The envelope is persisted in the durable marker and
  reused **verbatim** on every retry, so a retry cannot carry a different payload under the same
  key.
- **Distinct states**: `posted`, `queued`, `failed`, `intent-not-recorded` and
  `entry-update-failed`. An offline queued charge is **not** a posted charge: the entry keeps the
  pending tender, the marker records `queued`, and the operator is told not to take a second
  payment. The entry tender is flipped by a dependent queue operation after the charge really
  posts.
- **Fail closed**: if the intent cannot be recorded locally, the charge is **not** dispatched.
- Only an **explicit `{ success: true }`** from the charge IPC counts as posted. `{success:false}`,
  `undefined` and a thrown error all fail closed.
- The flow checkpoints state in a **durable marker cache** (`day-use-charge-markers`, separate from
  the date-range-scoped `pool-day-use` cache):
  1. `pending` before the network call (a failure here stops the dispatch);
  2. `queued` when the charge was accepted into the offline queue;
  3. `posted` + `tenderUpdated: false` immediately after the ledger confirms the charge;
  4. `posted` + `tenderUpdated: true` after the entry tender is flipped.
- If the charge posts but the entry update fails, the marker stays `posted` and the recovery action
  only flips the entry. It never re-posts.
- Markers record booking id/number, total, previous tender, guest, date, activity, error, status,
  the pinned booking revision, the queued charge reference and the persisted intent, so a pending
  problem can be reconstructed even when the entry row is no longer cached.
- `getPendingCharges` merges server pending rows, cached pending rows and marker-only rows. The
  background `pool-day-use` refresh re-applies the markers, and a marker cannot resurrect an entry
  the cache already shows as resolved.
- Implementation: `src/shared/dayUseCharge.js`, `src/main/domains/dayUseChargeMarkers.js`,
  `src/main/domains/pool.js`, `src/main/domains/bookings.js`, `src/main/domains/cacheRefresh.js`,
  `src/main/index.js`, `src/preload/index.js`.

### 4.4 One receivable owner (F05)

- A deposit can no longer be combined with a charge to a booking: the renderer refuses it, the
  deposit field is disabled for that tender, and the main process rejects the write.
- A zero-value entry cannot be charged to a booking (the charge writer rejects a zero unit price,
  which used to leave a permanent recovery problem).
- A booking-owned entry (posted, pending or queued tender) cannot be settled at the desk: the
  renderer disables the action and the main process rejects the settle RPC.
- `addBookingCharge` accepts the pinned `expected_updated_at`, so a retry cannot silently change
  the payload under the same key. The Day Use dependency and a pending-booking dependency are both
  preserved instead of overwriting each other.

### 4.5 Operator recovery UI

`src/renderer/src/components/DayUse.jsx`:

- Every unresolved charge is listed at page level and on its entry row, so one problem never hides
  another and a reload does not lose it.
- A posted charge whose entry still shows the internal pending tender offers **Fix entry** only.
- A queued charge offers no retry (retrying would enqueue a second operation) and tells the
  operator not to take a second payment.
- A charge that never posted offers **Retry** (same envelope) and **Clear pending**. Clearing opens
  a tender picker from the known payment list and requires an explicit "I checked Bookings → Charges
  and no charge exists for this entry" confirmation.
- **Charge voided — clear link** requires an explicit void confirmation **and** the real replacement
  tender.
- Status changes, balance settlement and deletion are blocked while a charge is unresolved.
- Deleting an entry whose charge posted successfully warns that the ledger charge remains.

### 4.6 Reporting consistency

- `src/shared/dayUseReporting.js` defines `isDayUseChargedToBooking` and a stable activity
  identity (`getDayUseActivityIdentity`, `isSameDayUseActivity`).
- A **posted** charge is excluded from Day Use revenue in the desktop tiles, the activity chips and
  the PWA estimate; guest counts, the Daily Schedule and the Guest List still include it.
- A **pending or queued** charge stays counted in Day Use revenue, so the amount is counted once.
- The desktop tiles and the guest list exclude cancelled rows.
- The PWA day-use projection now selects `payment_method` and `status`; before this the filter read
  a field the query never fetched, so charged entries survived the filter.

### 4.7 Accessibility and failure states (F14)

- The entry modal, the charge dialog and the settle dialog are real dialogs (`role="dialog"`,
  `aria-modal`, `aria-labelledby`, Escape to close). Every entry-form control has an accessible
  name; icon-only buttons are named; the segmented controls expose `aria-pressed`.
- Native `alert`/`confirm` dialogs were removed from the Day Use flows. Refusals and results appear
  as inline notices, and destructive actions use an inline confirmation.
- A failed list read no longer looks like an empty day: the last good rows stay on screen with a
  visible "last loaded" time, an explicit failure notice and a **Retry** button. Stale responses
  from an earlier date can no longer overwrite the current date.

---

## 5. Audit findings: what changed and what is still open

Source: `docs/engineering/day-use/AUDIT_2026-11-11.md`.

| Finding | Status | What was done / what remains |
| --- | --- | --- |
| F01 RPCs lack caller authorization | Open (proposed) | A session-scoped lodge/role guard, a deterministic slot lock and a stock contract are written in `docs/engineering/day-use/proposed/20261111120000_day_use_server_authority.sql`. **Never applied, never executed.** |
| F02 Update RPC not granted to the desktop session role | Open (proposed) | Grants/revokes for `anon`, `authenticated` and `service_role` are in the same proposal. Not applied. |
| F03 Offline queued charge falsely marked posted | **Fixed** | Queued is a distinct state; the entry tender is not flipped; the marker records the queued reference; the operator is told not to take a second payment. |
| F04 Two-step charge has no authoritative relationship | Partly fixed | Intent is now persisted before dispatch and fails closed; the charge and the entry are linked by a durable marker. There is still **no single atomic server command** — that needs the server-side work in F04/F01. |
| F05 Deposit and booking charge can collect twice | **Fixed** | Deposit + charge is blocked in the renderer and in the main process; booking-owned entries cannot be settled at the desk. The receivable policy is now "the booking ledger owns a charged entry". |
| F06 Availability is a non-atomic estimate | Partly fixed | Locally queued creates now count towards capacity; reopening a cancelled entry rechecks capacity, closed dates, archive state and resources. Server-side locking is still **missing** (proposed only). |
| F07 Stock mutation is not a complete contract | Partly fixed | The client no longer adds extras back to local stock after an online delete (the server never reversed them). Server-side locking, movement rows and the reversal contract are **proposed only**. |
| F08 Stable-key claims do not cover the operation | **Fixed on the client** | The caller intent id becomes the entry id, so a retry replays the same entry instead of creating a second one; the full charge envelope (including the pinned booking revision) is persisted and reused; both queue dependencies are preserved. Server-side payload validation is proposed only. |
| F09 "Counted once" revenue is not implemented everywhere | Partly fixed | The PWA projection bug is fixed, the desktop tiles exclude cancelled and posted-charged rows. The **SQL reports still sum every `pool_day_use.total` row** — this needs a server-side change and cross-surface reconciliation tests. |
| F10 Configurable setup blocked, save handling broken | **Fixed** | Open days, seasons and usual times are editable and persisted; edit/archive/restore exist; the `{data, meta}` response is unwrapped; the message is shown with the activity; a draft that fails to save stays on screen. |
| F11 Entry Save throws; free-text entry and filtering fail | **Fixed** | The missing import is restored; a typed name is preserved; one selection function owns key, price, rules and extras; the filter compares the activity identity the operator sees. |
| F12 Minimum/private and age guidance not exposed | **Fixed** | Warnings are shown in the form, block the save until acknowledged, and the acknowledgement is bound to the activity, date and party size. The main writer rejects an unacknowledged warning. |
| F13 Schedule and printed list are incomplete | **Fixed** | Configured slot times appear before the first booking, slots are sorted, a slot without a time is labelled, the date selector is global, the guest list separates active and cancelled parties and keeps the operator's notes. Print quality on real A4 paper is still unverified. |
| F14 Failures look like empty success; a11y incomplete | **Fixed in the renderer** | Read failures keep the last good data and show a retry; stale responses are discarded; dialogs, labels and inline confirmations replace native dialogs. |
| F15 Test evidence and labels are misleading | Partly fixed | New behavioural tests exercise the real save journey, the custom-name path, the filter, the setup save, the charge states, the capacity recheck and the deposit/settle guards; the Day Use shared and main modules now have their own typecheck projects. The **renderer component is still not typechecked** (`@types/react` is not installed) and no test executes SQL. |

---

## 6. What is missing, unproven, or still risky

1. **No server-side enforcement.** Capacity, activity rules, tenancy and stock are still decided on
   the desktop. Two terminals can race, and offline work can overfill a slot. The proposal exists
   but has never been applied or executed.
2. **No live signed-in click-through.** A real Supabase session was not available, so the charge
   recovery, the void-and-clear path, the real printer PDF and the multi-terminal race were not
   exercised end to end.
3. **No deployment.** No migration was created in `supabase/migrations/` or applied; no Supabase
   schema/RPC change was made; no installer was signed or published. The `day_use_config` table and
   the RPCs used here must be verified as present in the target project before go-live.
4. **SQL reports do not yet exclude a booked charge.** The desktop and the PWA do; the database
   reports still sum every Day Use row, so a charged entry can be counted twice in an SQL report.
5. **Full day-use entry editing is still deferred.** Only status, payment method and settle-balance
   can be changed. Do not fake it with delete-and-recreate: that creates a second financial record.
6. **No dedicated recovery audit record.** Clearing or fixing a charge updates the entry tender and
   removes the local marker. There is no separate server-side "who cleared this Day Use charge and
   why" record.
7. **Marker durability has a boundary.** Markers survive date changes and cache refreshes because
   they live in their own cache file. If the whole desktop profile cache is wiped, the marker cache
   goes with it, and the human booking reference stored in local `service_notes` is lost. The
   booking charge itself remains in the ledger.
8. **The renderer component is not typechecked.** `tsconfig.typecheck-dayuse-shared.json` and
   `tsconfig.typecheck-dayuse-main.json` cover the shared and main Day Use modules; the React
   component needs `@types/react`, which is not installed.
9. **No Mokolodi tenant setup has been performed.** Their activity names, prices, operating days,
   resources and staff capabilities still need to be configured on their actual lodge profile, then
   walked through with them.
10. **The working tree is mixed.** Day Use work is uncommitted alongside unrelated changes; see
    section 8. The last commit is `de6d2248` on `codex/lodge-event-invoices-20261106`. Nothing from
    this work was pushed.
11. **The routine entry form still shows more configuration than the audit's target flow.** The
    audit asks for a fast path (activity/session, guest or group, counts, tender). Pricing, extras
    and resources are still visible on the main form.

---

## 7. Verification performed in this round

| Check | Result |
| --- | --- |
| `npm run test:day-use` (`node --test tests/day-use-*.test.mjs`) | **176 pass / 0 fail** |
| `npm run test:day-use-main-load` | pass (bundle evaluates, `addPoolDayUse` exported, no top-level ReferenceError) |
| `npm run typecheck:day-use` (shared + main Day Use projects) | pass |
| `npm run typecheck:shared` | pass |
| `npm run typecheck:main` | pass |
| `npm run typecheck:renderer` | pass |
| `npm run test:inventory-offline-sync` | pass |
| `npm run test:offline-queue-critical` | pass |
| `npm run test:financial-integrity` | pass |
| `npm run build` (`lodge-camp`) | pass |

New behavioural coverage (not source-string checks):

- `tests/day-use-audit-remediation.test.mjs` — queued vs posted charge states, the persisted
  intent envelope, the deposit guard, the zero-value guard, the settle guard, the reactivation
  capacity recheck and the entry identity on a replayed save. It runs the real main-process module.
- `tests/day-use-render-behavior.test.mjs` — the real component is rendered: the save journey calls
  the add IPC, a party below the minimum is not written until the warning is accepted, a typed
  one-off name keeps its text, selecting an activity keeps its guests, the setup save keeps the
  lists, the guest list separates cancelled parties, the modal is an accessible dialog and the
  delete uses an inline confirmation.
- `tests/day-use-server-authority-proposal.test.mjs` — a **static** contract check of the proposed
  SQL. It proves the proposal says the right things; it proves nothing about the database.

Known pre-existing failures, not caused by this work and not part of the Day Use claim:

- `npm run typecheck:renderer-ipc` fails because `BarLocalWorkspace.jsx` is missing from the
  original `App` import tree.
- `node --test tests/offline-guards-behavioral.test.mjs` has 9 folio `requireOnline` failures.
- `npm test` (`tests/production-guardrails.test.mjs`) fails on an assertion that expects the RPC
  call style `supabase.rpc('...')`. The sources use `state.supabase).rpc('...')` at HEAD and at
  `de6d2248`, so this failure predates this work; the test aborts at its first assertion, so the
  later assertions are unverified. The same style mismatch fails
  `npm run test:preload-api` and `npm run test:preload-transport`, whose snapshots predate the
  Day Use preload additions. Neither is in the CI workflow list.

---

## 8. Current repository state (2026-11-11)

- Branch: `codex/lodge-event-invoices-20261106`
- `HEAD`: `de6d2248 feat(bar-local): local balance sheet API and stricter L03 type guards`
- No staged changes. No commit or push for the Day Use work.
- `git status --porcelain -- supabase` is empty: **no Supabase change**.
- Bar manual impact: **No Bar manual update required — lodge Day Use only.**

Day Use-related tracked changes:

- `PROJECT_STATE.md` — current Day Use entry.
- `src/renderer/src/components/DayUse.jsx` — P1 desk, schedule, guest list, charge recovery UI,
  setup editors, accessibility.
- `src/main/domains/pool.js` — rules, capacity, resource conflict, marker integration, deposit and
  settle guards, reactivation recheck, pending-read merge, intent id.
- `src/main/domains/dayUseConfig.js` — per-lodge config persistence, online-only save, revision
  check.
- `src/main/domains/dayUseChargeMarkers.js` — durable marker cache (new file).
- `src/main/domains/cacheRefresh.js` — day-use list projection and marker re-application.
- `src/main/domains/bookings.js` — pinned `expected_updated_at`, preserved dependencies.
- `src/main/domains/reports.js`, `src/renderer/src/components/Reports.jsx` — posted charges excluded.
- `src/main/database.js`, `src/main/index.js`, `src/preload/index.js` — day-use IPC surface.
- `src/shared/dayUseConfig.js`, `src/shared/dayUseReporting.js`, `src/shared/dayUseCharge.js` —
  shared rules, identity, reporting predicate and charge state machine.
- `src/main/domains/syncStore.js` — two typing fixes needed by the new Day Use typecheck project.
- `manager-pwa/src/lib/api.js` — full day-use list projection and PWA estimate.
- `tests/inventory-offline-sync-regression.test.mjs`, `tests/offline-guards-behavioral.test.mjs` —
  updated Day Use expectations.
- `package.json` — Day Use test and typecheck scripts.

Day Use-related untracked files:

- `src/main/domains/dayUseChargeMarkers.js`
- `src/shared/dayUseCharge.js`
- `scripts/day-use-main-load-check.mjs`
- `tsconfig.typecheck-dayuse-shared.json`, `tsconfig.typecheck-dayuse-main.json`
- `docs/engineering/day-use/proposed/20261111120000_day_use_server_authority.sql` (proposal only)
- `tests/day-use-activity-config.test.mjs`
- `tests/day-use-audit-remediation.test.mjs`
- `tests/day-use-charge-marker-behavior.test.mjs`
- `tests/day-use-charge-recovery-behavior.test.mjs`
- `tests/day-use-charge-revenue-invariant.test.mjs`
- `tests/day-use-charge-to-booking.test.mjs`
- `tests/day-use-list-contract.test.mjs`
- `tests/day-use-p1-ui.test.mjs`
- `tests/day-use-pool-behavior.test.mjs`
- `tests/day-use-pool-structure.test.mjs`
- `tests/day-use-render-behavior.test.mjs`
- `tests/day-use-server-authority-proposal.test.mjs`
- `tests/day-use-slot-rules.test.mjs`

Unrelated working-tree changes that must not be included in a Day Use commit:

- `docs/DEPLOYMENT_EVIDENCE_MATRIX.md`
- `docs/engineering/bar-local-first/EVIDENCE_LOG.md`, `.../MANUAL_IMPACT.md`
- `docs/engineering/lodge-events/` (untracked)
- `package-lock.json` and the `better-sqlite3` version bump in `package.json`
- Deleted `.tmp/*`, `build/config.gypi`, and `docs/bar-manual/build/*` files

---

## 9. How to verify locally

```powershell
node --test tests/day-use-*.test.mjs
npm run test:day-use-main-load
npm run typecheck:day-use
npm run typecheck:shared
npm run typecheck:main
npm run typecheck:renderer
npm run test:inventory-offline-sync
npm run test:offline-queue-critical
npm run test:financial-integrity
npm run build
```

For a real acceptance pass, use a signed-in lodge profile and test exactly:

1. Create a cash Day Use entry; confirm it appears in Desk, Daily Schedule and Guest List.
2. Print the Guest List and save the PDF; confirm no money columns appear and that the notes of a
   group are still readable.
3. Fill a slot to capacity; confirm the next entry is rejected; confirm `capacityUnverified` appears
   when an activity has no resolvable rule set.
4. Cancel an entry and reopen it; confirm the reopen is refused when the slot is now full.
5. Charge an entry to a booking; confirm Bookings → Charges shows exactly one charge.
6. Try to charge an entry that has a deposit; confirm the save is refused.
7. Go offline and charge an entry; confirm the entry stays "queued, not posted" and the operator is
   told not to take a second payment.
8. Force a charge failure; confirm the entry stays pending, Retry reuses the same envelope, and no
   second charge appears.
9. Post a charge successfully, then simulate the entry update failing; confirm **Fix entry** only
   flips the entry and does not post again.
10. Void a posted charge in Bookings → Charges, then use **Charge voided — clear link**; confirm
    the entry becomes deletable and the ledger still reflects the void, not a re-charge.
11. Confirm status/settle/delete are blocked while unresolved, and that deleting a resolved posted
    entry warns about the remaining ledger charge.
12. Open Activity Setup, add an activity with two open days and a season, save it, then make
    another change without reloading; confirm the lists stay intact and a conflicting save on
    another terminal is refused.

---

## 10. Recommended next steps for Mokolodi go-live

1. **Review and run the server proposal** on a disposable database
   (`docs/engineering/day-use/proposed/20261111120000_day_use_server_authority.sql`), then move it
   into `supabase/migrations/` and apply it to the target project.
2. **Fix the SQL reports** so a booked charge is counted once, and add cross-surface reconciliation
   tests (cash, deposit, posted, queued, uncertain, cancelled, voided, cross-period).
3. **Commit the Day Use work separately.** Stage only the files in section 8; never `git add -A`.
4. **Run the live acceptance pass** above on a disposable or Mokolodi test lodge with a real
   Supabase session. Record pass/fail per item; a behaviour test is not a substitute.
5. **Decide full edit.** Either add a supported edit RPC or keep the current "create/void and
   re-enter" workflow and train staff accordingly.
6. **Configure their tenant.** Activity names, prices, operating days/seasons, resources, staff
   capabilities; then walk through Desk, Schedule, Guest List and charge recovery with them.
7. **Simplify the routine entry flow** to the audit's fast path before it is used at volume.
8. **Release packaging.** Build/sign/publish the lodge installer and state the PWA Day Use limitation
   in the handover. No release is cleared by this document.
9. **P2 backlog** only after the P1 desk is accepted: online activity booking, memberships,
   donations, school module, activity yield reports.

---

## 11. Traps to avoid

- Do not store charge markers only on the date-range-scoped `pool-day-use` row. Changing the date
  or a background refresh will destroy them.
- Do not treat any of `{ success: false }`, `undefined` or a thrown error as a posted charge.
- Do not treat an **offline queued** charge as posted, and do not flip the entry tender before the
  ledger accepted it.
- Do not re-post a charge whose marker says `posted`; use **Fix entry**.
- Do not let a marker-only row resurrect an entry the cache already shows with a real tender.
- Do not dispatch a charge when the intent could not be recorded locally.
- Do not write `bookings.amount_paid` or `payment_status` from Day Use code.
- Do not solve a missing feature by adding Mokolodi/safari-specific fields, presets or labels.
- Do not add PWA day-use writes without changing the explicit view-only decision.
- Do not describe this work as deployed, released, live-tested or server-enforced.
- Do not move the proposed SQL into `supabase/migrations/` before it has been reviewed and run on a
  disposable database.

## 2026-11-11 — Luna remediation update (local; independent review required)

- Local repairs cover durable charge-intent persistence, queued tender/settlement guards, pinned booking revisions, offline duplicate stock reservation, online replay routing, dependent queue creation/reconciliation, setup CAS client use, conservative desktop cancelled/pending revenue filtering, and entry-form accessibility/simplicity.
- The two proposed SQL files remain unapplied and unexecuted. The main authority draft is not ready to become a migration: durable create/update receipt identity, full reopen/resource rules and inventory cost reversal/conservation still need database-owner review and executable disposable-DB acceptance. The setup CAS draft also needs authorization and concurrency execution.
- No live/signed-in acceptance, database deployment, migration, release, or customer setup occurred. Reporting is still incomplete across SQL reports, tender cash-versus-revenue, charge voids, and cross-period allocation. **NO-GO remains pending independent review and server acceptance.**
- No Bar manual update required; these changes are Lodge Day Use only.
- See [LUNA_REMEDIATION_REPORT_2026-11-11.md](docs/engineering/day-use/LUNA_REMEDIATION_REPORT_2026-11-11.md) for exact files and test results.
