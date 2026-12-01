# Independent verification of Day Use remediation

Reviewed 2026-11-11 against the uncommitted working copy on `codex/lodge-event-invoices-20261106`, HEAD `de6d2248`.

**Verdict: meaningful renderer repairs verified; financial recovery remains incomplete. Still NO-GO for customer trading.** The remediation summary overstates closure of F03/F04/F08/F10/F14/F15. The proposed SQL is appropriately outside migrations, but requires substantial correction before execution or adoption.

This review changes no application code or database. It adds isolated probes, browser evidence and this report. The original audit/evidence is preserved. No Bar manual update required: internal Lodge review only.

## Evidence and limits

- [Main-process probe results](verification-evidence-2026-11-11/main-probes.json), produced by [the independent probe script](../../../scripts/verify-day-use-remediation-20261111.mjs). Bundles the real pool, bookings, cache, configuration and queue code; only Electron/session/server are synthetic. Uses a temporary profile, never a real customer cache.
- [Browser observations](verification-evidence-2026-11-11/browser/observations.json), produced by [the independent browser script](../../../scripts/verify-day-use-browser-20261111.mjs). Real React/component, production CSS and Edge; synthetic IPC. Source hashes are recorded. These are not installed/live acceptance tests.
- Existing `node --test tests/day-use-*.test.mjs`: **176 pass / 0 fail** independently reproduced.
- `test:day-use-main-load`, `typecheck:shared`, `typecheck:main`, `typecheck:renderer`, `test:inventory-offline-sync`, `test:offline-queue-critical`, `test:offline-pos-critical`, `test:financial-integrity`, and the Lodge `build`: passed independently.
- **`typecheck:day-use` fails:** `src/main/domains/dayUseChargeMarkers.js(199,35): TS2862: Type 'T' is generic and can only be indexed for reading.` The shared portion passes; the Day Use main portion fails.
- No SQL executed, no signed-in server acceptance, no migration applied, no deployment. Current repository migration search still finds the old unguarded create/delete and the authenticated-only update grant. Production schema/grants remain unverified.
- Unrelated baseline failure claims in the handoff were not re-certified in this round. A green build does not establish runtime, financial, SQL or accessibility correctness.

## Verified improvements

The browser now saves an entry after an advisory warning is acknowledged, closes the dialog after success, preserves custom activity text and filters matching guests correctly. Setup exposes edit/archive/restore and operating rules; activity/resource saves retain visible lists and show success. The schedule displays unused configured slots. The active Guest List excludes cancelled parties and preserves group operational notes. Entry controls have accessible names, initial focus moves into the entry form, and Escape closes it. Read failures have visible failure guidance. The booking-owned settlement button remains visible but is disabled; the main settlement guard also exists.

The shared charge helper now distinguishes queued from posted and stops dispatch when its *dependency throws* during intent recording. The production persistence path does not actually throw for the tested disk failure (R01). These are different claims.

## Remaining actionable findings

### R01 — P1: real marker persistence still fails open (original F04)

`src/main/domains/cacheStore.js:55-67`, `dayUseChargeMarkers.js:78-79,120-121`, `pool.js:620-639`, and `src/shared/dayUseCharge.js:191`.

The cache writer catches write/rename failures and returns normally. Marker upsert and its IPC therefore report success even when no intent was stored. The new shared-helper guard only catches a thrown dependency; it cannot see this failure.

**Reproduced:** point the isolated profile at a missing cache directory and use the real marker writer with `postDayUseCharge`. It logs ENOENT, dispatches the charge once and returns `posted`, with no marker file. This disproves the claimed fail-closed production behavior.

Required: a durable, acknowledged financial-intent write; propagate write failures before dispatch. Verify disk/rename failures through the real dependency, not a mocked throwing function. Preserve the original intent on ambiguous outcomes and avoid claiming that an uncertain network reply proves nothing was charged.

### R02 — P1: queued charge can be cleared to Cash while its charge remains queued

`src/renderer/src/components/DayUse.jsx:1533-1541,915-924`; `src/shared/dayUseCharge.js:296-302`; `src/main/domains/pool.js:159-176`.

The entry-row chip hides clearing for queued charges, but the top recovery banner offers **Clear pending** for every non-posted charge. The clearing helper and main payment updater do not reject a queued booking charge.

**Reproduced in browser and main:** a queued charge opens the clear dialog and changes the entry to Cash. The `add_booking_charge` remains queued. The generic local update helper changes the dependent `dayuse-charge-apply` payload from `Charge to booking` to `Cash`. On replay, the booking can be billed while Day Use also looks desk-owned and permits desk settlement.

Required: block clearing/settlement/tender reassignment for queued or uncertain financial intents at the authoritative write boundary, with an explicit supported cancellation/reconciliation flow. Do not mutate an already queued financial envelope to recover it.

### R03 — P1: an explicitly null pinned booking revision is recomputed

`src/main/domains/bookings.js:2586-2588,2650`; `src/shared/dayUseCharge.js:144`.

The intent stores `expected_updated_at: null` when no revision was available. The booking writer treats explicit null as omission and replaces it with the current cache revision. A pending booking also overrides the pinned value on the offline path.

**Reproduced:** the same stored intent/key sends revision `08:00` then `09:00` after a cache change. It is not an immutable RPC envelope. A receipt hash can reject recovery after an ambiguous success.

Required: distinguish absence from explicit null, and pin the complete effective server envelope before its first dispatch, including dependency-related revision treatment. Test through the real booking writer and queue replay.

### R04 — P1: repeated offline Save reserves inventory twice

`src/main/domains/pool.js:490-505,576-584`.

The online path looks for an existing entry; the offline path always reserves extras before the queue deduplicates its ID.

**Reproduced:** submit the same valid intent twice, with one stock item each. One local entry and one queued create remain, but stock falls from 10 to **8**, instead of 9. With a capacity limit or exclusive resource, the same retry can instead be rejected as a conflict with itself.

Required: recover the original local operation before availability checks/cache effects; compare its canonical payload; reserve stock exactly once. A stable ID alone does not make the operation idempotent.

### R05 — P1: committed-create recovery runs checks against itself and bypasses payload validation

`src/main/domains/pool.js:386-505`.

Availability, stock and rule checks run before existing-ID recovery. The existing-ID shortcut then accepts any request sharing that ID without comparing the original payload or invoking the proposed server hash contract.

**Reproduced:** an unchanged retry of a two-person booking in a now-full two-seat slot fails because its own committed row is counted again. Separately, a changed guest/price request receives `idempotent: true` with the old total and no authoritative RPC call.

Required: distinguish replay from a new booking before applying new-booking checks, retain the original request, and validate ID/payload reuse authoritatively. Main-process shortcuts must not bypass the server contract. Test successful commit/lost reply/full slot, changed-payload reuse, resources, stock and later rule changes.

### R06 — P1: queued-charge completion has gaps across reconnect and cache refresh

`src/main/domains/pool.js:650-685`; `src/main/domains/infrastructure.js:1826-1838,1927`; `src/main/domains/dayUseChargeMarkers.js:210-291`.

The dependent tender update is created by a second renderer callback and only while `state.isOnline` is false. If connectivity returns between enqueue and callback, no dependent update is created. Renderer closure between those calls has the same incomplete-operation risk. Replay has no Day Use marker success/failure reconciliation: it patches sync flags and refreshes rows but leaves the durable marker `queued`.

**Reproduced:** confirmation after reconnect queues zero tender updates. Separately, modelling the confirmed posted row hides the queued marker while that row is cached; evicting it through the normal date-range cache boundary makes a marker-only queued entry reappear. The latter probe models final cache state, not a full live replay.

Required: create the complete dependent operation graph in the main process durably; reconcile accepted/rejected receipts with marker state independently of the renderer and date cache. Cover reconnect-between-steps, process restart, replay failure and date switching after success.

### R07 — P1: configuration revision check is not atomic

`src/main/domains/dayUseConfig.js:135-165`.

The client separately reads a revision and performs an unconditional whole-list upsert. Both editors can pass the same revision check, then overwrite each other. A revision-read error also falls through to the write. The proposal adds no authoritative setup save contract or manage permission.

**Reproduced with the real save module and interleaved synthetic server replies:** both saves fulfil; both upsert; the second list wins.

Required: an authorized server-side compare-and-swap setup contract, including initial creation, full validation and conflict recovery. Preserve the draft on conflict. Do not describe the current client pre-check as protection against simultaneous saves.

### R08 — P1: proposed SQL drops safeguards and remains incomplete

File: `proposed/20261111120000_day_use_server_authority.sql`. **Source review only; never executed. Do not apply this draft unchanged.**

- **Update changes status during payment-only edits:** line 523 defaults an omitted status to `checked_in`, then line 584 writes it unconditionally. Fix-entry/queued tender updates could reopen a completed/cancelled visit. The existing update migration preserves omitted status.
- **Update removes current expected-revision checks and operation receipts:** the replacement ignores both incoming `expected_updated_at` and `idempotency_key`. A retried settlement can be applied after intervening changes. It also lacks status validation and booking-owned settlement guards.
- **Reopen checks are incomplete:** lines 546-580 recheck archive/capacity but omit closed dates, weekdays, seasons and exclusive resources. Create stores resource fields without enforcing overlap. Slot identity comes from caller key/name; equivalent name-only/keyed requests can be counted differently rather than canonicalised through the saved activity.
- **Create replay is not a durable operation receipt:** its hash is stored on the entry that delete physically removes. Replaying create after deletion can recreate it and consume stock again. Concurrent identical creates can also race before their row exists rather than both returning the original receipt.
- **One-off activity contract conflicts with the repaired UI:** lines 289-290 reject any named activity absent from setup, while the UI explicitly supports typed one-off names. Resolve that contract deliberately; do not silently remove the feature through a migration.
- **Rule and setup authority is incomplete:** no minimum-party/age exception contract, exclusive-event/resource contract, setup role/revision contract or atomic Day Use-to-booking ownership relationship is established. No receipt-backed recovery/void check is added.
- **Inventory movements use sale prices as cost:** lines 430-435 put `v_unit_price` from the chargeable extra into `unit_cost/total_cost`. Consumption/reversal costs must use the stock valuation contract and preserve original cost. Legacy rows already lacking consumption movements can receive invented reversal movements; cancellation/delete semantics need explicit migration and conservation acceptance.
- **Helper exposure:** `app_day_use_resolve_template` is SECURITY DEFINER, accepts arbitrary lodge IDs and has no caller guard or explicit privilege revocation, unlike the guarded mutation entry points. Review every new helper's grants and data exposure.

Required: preserve existing contracts while adding guards; make the draft executable against a disposable fixture database, then run actual authorization, replay, concurrency, stock conservation and reporting assertions. Static phrase-presence tests do not establish any of these properties. Keep all server changes explicitly unapplied until reviewed and tested.

### R09 — P2: accessibility and routine-entry simplicity are still incomplete

`src/renderer/src/components/DayUse.jsx:2300-2305,2631-2680`.

The entry dialog has an accessible name and initial focus, but no focus trap/background inert handling or focus restoration. **Browser reproduced:** Tab from the final form button leaves the modal. The recovery dialog's tender select has no associated label/accessibility name. Escape handling attached only inside a dialog cannot help when focus has escaped it.

The default entry form still contains 20 controls in this fixture; pricing, optional resource/extras and the saved/free-text activity choice compete with guest/session/tender. At a 390px viewport the four-column activity row compresses status/activity/time controls severely; the dialog scrolls 1,751px of content in a 776px panel. See [mobile evidence](verification-evidence-2026-11-11/browser/16-mobile-entry.png). The screenshot is a component fixture, not certification of PWA or phone support.

Required: shared accessible dialog behavior with trapping/restoration/inert background and labels on every recovery control. Make the routine form activity/session, guest/group/counts and tender first; disclose pricing overrides, extras and resources when applicable. Stack controls at narrow widths. Keep setup/configuration optional and the terminology generic.

### R10 — P2: typecheck evidence and test scope still need correction

`src/main/domains/dayUseChargeMarkers.js:199`; `tsconfig.typecheck-dayuse-main.json`; `tests/day-use-render-behavior.test.mjs:41-80`.

The Day Use main project currently lists only `dayUseChargeMarkers.js` as its root. It checks that module's dependency graph, not `pool.js`, `bookings.js`, `dayUseConfig.js` or the React page. The renderer behavioral suite evaluates the actual component source against a custom hook/JSX runtime; it is useful but is not real React/DOM acceptance. Independent browser checks above supply that separate evidence.

Required: fix the TS2862 error; make check names/docs match their actual scope or add focused checking for changed boundaries. Keep synthetic, static, rendered, live and deployed evidence clearly distinguished.

## Reporting and release blockers remain open

The PWA projection fix is present, and desktop Day Use tiles exclude posted-booking charges and cancelled rows. This does not close reporting. SQL reports remain unchanged; desktop `getPoolRevenueSummary` (`reports.js:1507`) selects no status and includes cancelled rows, as does the offline estimate at line 820. Pending/queued/uncertain ownership, cash versus earned revenue, voids and cross-period allocation still need reconciliation tests. The acknowledged F09 blocker extends beyond one SQL predicate.

Do not mark financial remediation complete from the 176 passing tests, or move the proposal into migrations based on its static tests. Repair the operation lifecycle first, prove its recovery/concurrency cases, then perform disposable server and signed-in acceptance. Future sessions/manifests/shared resources and generic hospitality requirements remain in [the separate requirements record](../CONFIGURABLE_HOSPITALITY_NEXT_BUILD.md); they are not implicitly implemented by these repairs.
