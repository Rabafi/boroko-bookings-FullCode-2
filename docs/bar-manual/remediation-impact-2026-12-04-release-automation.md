# Bar manual impact — Command Central release automation (2026-12-04)

```text
Bar manual impact:
- Not required
- Command Central assessed separately from customer-visible Hospitality POS update behavior.
- Affected tasks or sections: none in the Bar customer manual / quick-start.
- Screenshots affected: none.
- Quick-start affected: none.
- Verification performed: source review of release paths; scope isolation test (Local Bar + Legacy POS excluded); build + tests.
- Reason if no update is required: see below.
```

## Command Central (separate assessment)

Command Central release automation (`Releases.jsx` App Versions, `applyReleaseAction`, `approve_artifact`, `approve_staged`, `approve_full`, discovery, audit, `app_release_*`, scheduler) is **internal master-administrator administration**. No customer-facing Bar setup, navigation, visible control, permission, daily workflow, financial/stock behavior, supported equipment, or available Bar feature changes. No Bar customer manual or quick-start change.

**Fixes 1–3 assessment.** (1) `approve_artifact` binds explicit master-admin reapproval + fresh reauth to the exact verified artifact fingerprint; `approved_artifact_fingerprint`, `approved_at`, atomic audit; preserves full/staged/paused + percentage + `paused_from`; `Pause full`; confirmed widening; separate `resume`; rejects stale/unverified/retired; no Bar permission change. (2) Cloud updater accepts only a canonical single approved `.exe` from fixed repo + exact tag + matching size + sha512 + fingerprint; rejects nested/external/encoded/query/fragment/traversal/multi-artifact/mismatch; revalidates before offer/download/install incl cached + installed bytes; serialized shared updater; no downgrade/unrestricted fallback. (3) Safe install/quit handoff; explicit confirmation; at-most-once bounded handling; failure leaves app usable + safe retry + revalidation; no claim `installed`; no customer recovery change. Legacy POS + Local Bar excluded + unchanged.

## Customer-visible Hospitality POS update behavior / recovery (separate assessment)

The cloud **`hospitality-pos`** (Restaurant & Bar POS) build shares the cloud auto-updater. The change makes updates **safer and only deferred, never newly unsafe**:

- Updates are only offered for a specific **approved + verified** version/artifact; nothing new is force-started.
- On pause/retire or **gate outage**, the app **defers** the update with a clear "update eligibility could not be checked" message; **no unrestricted-GitHub fallback**; **no downgrade**; **already-installed app keeps working**; a downloaded cached update is **revalidated before install**.
- **Local Bar** package maintenance and **Local Bar recovery** are unchanged: local Bar never downloads an application release from a hosted feed; signed offline package path intact; **not part of this distribution path.**

No Bar customer control/step is added or renamed; existing update UI still reports status. Operator-facing recovery detail is in the internal runbook `docs/COMMAND_CENTRAL_RELEASE_AUTOMATION_RUNBOOK.md`. 

**Decision: Bar manual Not required** for this source change. This is **not** a release; no PDF regenerated. Before shipping `hospitality-pos`, **reassess** against AGENTS.md Bar rules + `docs/bar-manual/maintenance.md`, verify packaged approved manual + quick-start + offline guides + screenshots against the changed build, and record evidence. Internal signing/deployment/Command-Central mechanics stay out of customer PDFs. Production publication + real rollout require explicit authorization.
