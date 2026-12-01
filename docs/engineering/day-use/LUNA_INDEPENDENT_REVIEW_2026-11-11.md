# Independent review of Luna's first remediation pass

Reviewed 2026-11-11. **Partial acceptance; further fixes requested from Luna. NO-GO remains.** This is a later review than `INDEPENDENT_VERIFICATION_2026-11-11.md`, whose original evidence is preserved. The user subsequently identified missing visible price labels in Activity Setup; that fix has been added during this review.

## Independently confirmed

- Existing Day Use suite: **180 pass / 0 fail**. Scoped `typecheck:day-use` passes and is now accurately named as shared helpers plus marker-cache dependencies. Main-load check and Lodge build pass.
- The real marker-cache ENOENT failure now propagates: no charge is dispatched and the outcome is `intent-not-recorded`.
- The stored explicit null booking revision remains null on both calls despite booking-cache revisions changing.
- Clearing a known queued charge is refused; its tender stays pending and its dependent operation keeps `Charge to booking`.
- Matching repeated offline entry creation leaves one entry/queued create and reduces stock 10 to **9**, once.
- A confirmation callback after reconnect now persists its dependent tender operation.
- The config writer invokes the proposed CAS RPC rather than performing a client read/unconditional upsert. Its unavailable-RPC probe fails closed. **No server CAS acceptance is established; the RPC draft is unapplied.**
- Real React/Edge check: optional resources, pricing/deposit and extras sections are collapsed; 14 of the fixture's 20 form controls are visible initially. Tab from the final entry button stays within the dialog. Saving after warning acknowledgement, filtering, configuration response handling and guest-list notes still work. The queued banner no longer offers Clear pending.
- Activity Setup now has permanent, input-associated Adult price and Child price labels with currency. Flat, hourly, default duration, package name and package price also have visible labels. Desktop and 390px screenshots are retained separately from the original audit.

Evidence: [main probes](luna-review-evidence-2026-11-11/main-probes.json), [browser observations](luna-review-evidence-2026-11-11/browser/observations.json), [desktop setup labels](luna-review-evidence-2026-11-11/browser/17-setup-visible-pricing-labels.png), [narrow setup labels](luna-review-evidence-2026-11-11/browser/18-setup-mobile-pricing-labels.png). Browser evidence uses synthetic IPC; it is not deployed or signed-in acceptance. Source hashes identify the version captured.

`test:offline-queue-critical` currently fails on a Conference source assertion expecting `window.api.conference.delete(id)` in the mixed tree. This review does not certify that unrelated failure as a HEAD baseline regression or repair it.

## Further concrete defects sent to Luna

1. **P1 — Full-slot recovery still stops before the RPC.** `pool.js` still checks capacity/resources/rules before authoritative replay. The same committed two-person entry in a full two-seat slot is rejected as another two people. Removing the old unsafe existing-row success shortcut has not repaired this failure. A canonical original intent must reach authoritative replay without being treated as a new booking.
2. **P1 — Offline payload comparison omits meaningful fields.** `_day_use_intent_signature` excludes deposit, status, hourly price/duration, package pricing and other effective fields. The real-module probe changes omitted fields on the same ID and receives idempotent success with the old total. Signature construction is duplicated rather than being one canonical effective request. Full-operation comparison is required.
3. **P1 — Online idempotent receipts still deplete the local stock projection.** `addPoolDayUse` calls `adjustLocalInventoryExtras` even when the authoritative result says `idempotent:true`. A synthetic receipt representing an already-committed operation reduces the unchanged local stock projection 10 to 9 despite creating no new consumption. Project authoritative outcomes without reapplying effects.
4. **P1 — Ambiguous network failures still permit clearing to Cash.** `postDayUseCharge` stores `state:'failed'` for an exception after possible server commit. The main writer blocks pending/queued markers but allows failed markers. In the actual shared/main probe, the lost-reply scenario can still be cleared successfully. Unknown must remain distinct from definitively rejected, with truthful guidance and no desk collection/tender reassignment until reconciled.
5. **P1 — Queue/marker orchestration remains incomplete.** Main now creates a dependent update, but these are separate queue writes. The marker's queued-charge identity still arrives through a later renderer write, so replay can precede that binding and cannot find the marker. A late renderer `queued` update can overwrite a known receipt state. Bind the operation graph and marker durably before replay, preserve monotonic receipt-backed state, and cover restart/dead-letter recovery through the real replay code. This is source review; the old cache-eviction probe does not invoke the new success hooks and is **not** proof that the new normal success path resurrects a marker.

The SQL drafts still have known incomplete authorization/config validation, durable receipts, resource/rule enforcement, stock cost/reversal and reporting contracts. Leaving a draft unapplied is correct release hygiene; it does not complete the implementation task. An installed PostgreSQL runtime was found at `services/bar-local/.local/pg17runtime/pgsql/bin/`; Luna was instructed to use a fresh, identity-verified disposable Day Use cluster for executable tests without using an existing Bar/application database.

## UX assessment

The routine form is improved, and the reported missing pricing labels are repaired in the working code. Further design acceptance is still needed: the default form retains both saved activity and free-text name controls, operational status, duration and multiple notes; mobile stacking produces a long form. Optional disclosure is a useful first step, not evidence of a completed fast front-desk flow. Check the complete workflow with realistic staff tasks before describing it as world class.

No live schema, customer data, migration, deployment or release was changed by this review. No Bar manual update required: internal Lodge review only. Luna continues implementing; its final report and later evidence must be reviewed separately.
