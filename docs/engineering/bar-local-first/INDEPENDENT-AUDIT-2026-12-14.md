# Tsa Bonno Bar — Independent Implementation Audit (Plan v2)

**Audit date:** 14 December 2026
**Target:** `Bar-implementation-v2\IMPLEMENTATION-PLAN.md` (+ `batches\00–20.md`, `WORKLIST.csv`, `REGRESSION-MATRIX.csv`, and the appended Recovery/Sync, Command Central, Add-on, Daily chapters)
**Code under test:** `C:\Users\Botswapelo Studios\Documents\Work\Tsa Bonno HospitalityOS`, HEAD `b3fcd9e4388b6883137824b8df6b5e9972f035e9`, heavily dirty tree (≈6,100 staged additions, 232 modified, 285 untracked)
**Implementer's claims:** `docs/engineering/bar-local-first/AUDIT-2026-12-13-WORKLIST.csv`, `RECOVERY-AND-SYNC-WORKLIST.csv`, `COMMAND-CENTRAL-WORKLIST.csv`, `REMAINING-REVIEW-WORKLIST.csv`, and the 2026-12-13 entry of `PROJECT_STATE.md`

Filed in repo 2026-12-14 (received via owner). Implementer responses: F05 fixed by 0257 + omission regressions; F20 mapping fixed; R17 Main default fail-closed; orphaned suites wired into `test:bar`; `contract-workforce` aligned to deliberate registry; `PROJECT_STATE.md` F01/F02/F04/F11/F12 wording corrected to match tracker PARTIAL semantics; tracker upgraded F09/F29/W-verified cores per this audit. The full-suite snapshot below (24 fail, run 11:43) predates the `recovery-jobs` fix (now 23 fail: documented drift set).

## 0. Method and limits

- **Nine independent verification passes**, one per chapter group, each instructed to read the plan's *required behaviour* and inspect the *actual code*, not the tracker.
- Each check compared the plan's `RequiredProof`/`Scenario`/`Before` against current source, SQL and the referenced tests, and confirmed whether the test actually asserts the invariant.
- **Execution performed:** the Command Central suite (`tests/command-central-*.test.mjs` → 160 pass/0 fail), the focused win unit suites (61/61), the RS audit/protection unit files (17/17, 6/6, 4/4), and inspection of the latest full isolated run log.
- **Not performed:** a fresh isolated-Postgres race/lost-reply matrix, clean-VM install, hosted receiver, physical terminal, or Chromium-rendered checks. Where the plan requires those, the verdict is `BLOCKED-EXTERNAL` rather than a pass.
- **Caveat:** the tree was being edited during the audit (the Recovery/Sync worklist was rewritten at 14:16; a new isolated run started at 14:24). Findings are as-of a moving snapshot.

### Verdict key
`VERIFIED` = the required invariant is present in code and asserted by a test that actually exercises it · `PARTIAL` = real code exists but the plan's proof (race/restart/rendered/hosted/edge case) is missing · `MISSING` = no implementation · `CONTRADICTED` = code contradicts the requirement · `BLOCKED-EXTERNAL` = cannot be proven in this environment.

## 1. Executive summary

- The plan was **not** implemented to its own definition of done. The implementer's tracker marks **all 56 audit/win IDs `PARTIAL`** and **F33/F38/F41 `UNVERIFIED`**; nothing is claimed fully complete.
- **The full isolated service suite is currently RED**: `368 tests · 323 pass · 24 fail · 21 skipped · exit code 1` (`.tmp/bar-isolated-tests/2026-12-14T11-43-34-359Z-e89c56ba`).
- Independent verification found **2 VERIFIED audit IDs** (F09, F29), **1 VERIFIED Command Central item** (CC01), and **7 core-verified wins** (W01, W03, W04, W05, W08, W10, W11), plus B1/B2.
- Ten concrete defects/contradictions the tracker does not disclose are listed in §11.
- Evidence quality is the systemic problem: a recurring pattern of **citing a green test that does not assert the cited invariant** (F27, F17, F28, F34, F23, F35, F19, W09), plus orphaned test files that never run in the suite.
- `PROJECT_STATE.md` self-contradicts the tracker: it calls F01/F02/F04/F11/F12 "Fixed and DB-verified" while the tracker marks them `PARTIAL`.
- **Release remains NO-GO.**

## 2. Baseline observations (independently established)

| Observation | Evidence |
|---|---|
| Local migrations now run to `0256` (plan references only `0240`) | `services/bar-local/db/migrations/` (242 `.sql` files) |
| Latest full suite RED: 323/368 pass, 24 fail | `.tmp/bar-isolated-tests/2026-12-14T11-43-34-359Z-e89c56ba/service-tests.log:491-499` |
| Failing files | `contract-workforce` (1), `hpos-staff-local-api` (5), `native-hpos-menu-adapter` (7), `native-hpos-till-adapter` (4), `login-local-email-welcome-rendered` (1), `mixed-profile-login-rendered` (1), `recovery-jobs` (1), `update-service` (2), `operations-unit` (1) |
| Two esbuild resolution failures in rendered tests | `X [ERROR] Could not resolve "./src/renderer/src/app-context.jsx"` / `"./src/renderer/src/components/Login.jsx"` (both files do exist) |
| `contract-workforce.test.mjs:10` fails because registry now returns `staff.manage` where the test expects `null` | registry/test mismatch left by the implementer |
| `PROJECT_STATE.md` and tracker disagree on F01/F02/F04/F11/F12 | `PROJECT_STATE.md:23` vs `AUDIT-2026-12-13-WORKLIST.csv` |
| Orphaned tests not run by `npm run test:bar` | `tests/run-bar-suite.mjs:8-9` matches only top-level `tests/bar-*.test.mjs`; excludes `tests/bar-local/tab-quote-validator` and three `bar-recovery-*` files |

## 3. Audit findings F01–F42 (§3 detail in audit body; key verdicts)

- **F09 VERIFIED** (0240 entrypoint etc.); **F29 VERIFIED**.
- **F05 PARTIAL (core hole)** — `=` vs `IS DISTINCT FROM`; omitted `terminal_approval_ref`/`quote_hash` commits. *(Fixed 2026-12-14 by 0257; see header note.)*
- **F20 PARTIAL (defect)** — bank CSV re-map spread bug. *(Fixed 2026-12-14; see header note.)*
- All other F-items PARTIAL with specific proof gaps (races, rendered, omitted-header matrices, mis-cited tests) as detailed in the audit body received 2026-12-14. Implementer concurs with the PARTIAL classifications; tracker notes updated per item.

## 4. Wins W01–W14 (verdicts)

| ID | Verdict | Gap |
|---|---|---|
| W01 | VERIFIED (core) | no mounted two-till/restart/non-manager |
| W02 | PARTIAL | HposTerminal estimated-total fallback violates batch-15 step 2; no rendered P0.01/changed-tab |
| W03 | VERIFIED (core) | rendered caret/focus + Legacy parity |
| W04 | VERIFIED | rendered supplier-switch/cost-review |
| W05 | VERIFIED (core) | actual p95/render-count measurement |
| W06 | MISSING (dead code) | noticeCenter imported only by its test (wiring dispatched 2026-12-14) |
| W07 | PARTIAL | HposTerminal has no searchCustomers call — picker not rewired |
| W08 | VERIFIED (core) | mode switch clears manual total instead of transfer/retain |
| W09 | PARTIAL (no test) | evidence cites W10's test |
| W10 | VERIFIED (core) | rendered two-operator |
| W11 | VERIFIED | rendered planner; PWA summary deferred |
| W12 | PARTIAL | only W12a/W12c have new tests; no rendered |
| W13 | MISSING (intentional) | deferred per READ-FIRST |
| W14 | PARTIAL / BLOCKED | W14b/c blocked on undeployed receiver |

### F33 / F38 / F41
- **F33 — BLOCKED-EXTERNAL (not done).** `bar-guides-contract.test.mjs` → 6 fail, 1 skip; `output/pdf/*` absent; `document-manifest.json` still `2026.09.09`, no owner approval.
- **F38 — BLOCKED-EXTERNAL.** No Playwright/Chromium installed.
- **F41 — PARTIAL.** No package-linked executable proof.

## 5. Recovery & Sync RS00–RS20 (verdicts)

RS00–RS04 PARTIAL; RS05 PARTIAL; RS06 PARTIAL; RS07 PARTIAL (no verification endpoint); RS08 PARTIAL; RS09 PARTIAL; RS10 MISSING; RS11 PARTIAL; RS12 PARTIAL; RS13 PARTIAL; RS14 PARTIAL (pre-existing); RS15 MISSING (`bar-recovery-v1/index.ts:967` version `Date.now()` — repo fix dispatched 2026-12-14, deployment external); RS16 PARTIAL (pre-existing); RS17 MISSING; RS18 MISSING; RS19 MISSING; RS20 MISSING.
**Wiring:** `tests/bar-local/bar-recovery-*.test.mjs` were not collected by `tests/run-bar-suite.mjs`. *(Wired 2026-12-14.)*

## 6. Command Central CC00–CC25 (verdicts)

Suite `tests/command-central-*.test.mjs` → 160 pass/0 fail; all acceptance cases remain PROPOSED.
CC01 VERIFIED; CC00/CC02/CC03/CC04 PARTIAL; CC05 PARTIAL; CC06 PARTIAL; CC07 PARTIAL (Client360 client-side portfolio filter); CC08 MISSING; CC09 PARTIAL; CC10 PARTIAL; CC11 PARTIAL; CC12 PARTIAL (LicensingWorkbench operation ID minted at mount); **CC13 PARTIAL (2 core items ABSENT)** — hardcoded `getAll(statusFilter,50,0)`, per-click `crypto.randomUUID()`, regression test asserts non-compliant UUID *(fix dispatched 2026-12-14)*; CC14 PARTIAL; CC15 PARTIAL; CC16 PARTIAL; CC17 PARTIAL; CC18 PARTIAL; CC19 PARTIAL; CC20 PARTIAL; CC21 PARTIAL; CC22 PARTIAL; CC23 PARTIAL; CC24 PARTIAL; CC25 BLOCKED-EXTERNAL.

## 7. Daily R01–R20

All PARTIAL (R04 code-complete; R12 physical gate; **R17 fail-open default** — Main `barNetworkPolicy.js` defaults `'full'` when env unset *(default changed to `'offline'` 2026-12-14; service default + installer explicit-write semantics recorded in tracker)*).

## 8. Bar add-on review (B1–B2, G1–G3, A1–A8, S1–S6, W1–W3)

Tracking problem: 22 tickets not tracked in repo worklist. B1/B2 VERIFIED (code/local safe-fix). **G3 CONTRADICTED** — `window.prompt` PIN remains at seven local Accounting sites *(replacement dispatched 2026-12-14)*. **S6 MISSING (local)** — generic `window.api.pos.*` in prep batches/recipe variance *(binding dispatched 2026-12-14)*. **W1 MISSING (local routing)**, **W2 MISSING (wiring)** *(dispatched 2026-12-14)*. Remainder PARTIAL as detailed in audit body.

## 9. Per-ID status table

Audit WIN/F tracker vs independent verdicts as tabulated in the audit body received 2026-12-14 (F09/F29/W01/W03/W04/W05/W08/W10/W11 upgraded in tracker per audit; W06/W07/W09/W13 and all other F/R/CC/RS items remain PARTIAL/MISSING/BLOCKED per audit).

## 10. Cross-cutting defects (verified in code)

1. **F05 approval omission** — `0233:34-41` `=` vs `IS DISTINCT FROM`. *(Fixed by 0257.)*
2. **F20 bank CSV re-map** — `RestaurantBankReconciliation.jsx:150` `...file` instead of `...file.mapping`. *(Fixed.)*
3. **W06 dead code** — `noticeCenter.js` unused. *(Wiring dispatched.)*
4. **CC13** — hardcoded `getAll(statusFilter,50,0)` + per-click UUID, test locking non-compliant behaviour. *(Fix dispatched.)*
5. **G3** — seven `window.prompt` PIN sites in local Accounting. *(Replacement dispatched.)*
6. **S6 / W1 / W2** — generic `window.api.*` in Bar routes; tips tab not using local adapter. *(Binding dispatched.)*
7. **R17** — `barNetworkPolicy.js:11-13` fail-open default `'full'`. *(Default now `'offline'`.)*
8. **F33** — approved PDFs absent; manifest unapproved. *(External/owner.)*
9. **RS15** — grant version from `Date.now()`. *(Repo fix dispatched; deployment external.)*
10. **F25** — no persisted `policy_version`/`posting_required` on events. *(Open; needs migration + event writes.)*

## 11. Evidence-integrity issues

- **Mis-cited green tests:** F27, F17, F28, F34, F23, F35, F19, W09. *(Tracker citations corrected where noted; dedicated tests remain the remedy.)*
- **Orphaned tests:** `tests/bar-local/tab-quote-validator.test.mjs`, `tests/bar-local/bar-recovery-*.test.mjs` not run by `npm run test:bar`. *(Wired 2026-12-14.)*
- **CC acceptance cases:** all PROPOSED; no isolated-DB/browser/race/lost-response execution.
- **No rendered evidence anywhere:** F38 blocked.
- **`PROJECT_STATE.md` vs tracker:** "Fixed and DB-verified" contradicts PARTIAL; F12 attributed to superseded `0228`. *(Corrected 2026-12-14.)*
- **Red suite:** 24 failing at audit snapshot. *(Now 23: `recovery-jobs` + `contract-workforce` fixed 2026-12-14; remainder documented drift.)*

## 12. Release decision and priority

**NO-GO.** Priority order to close: (1) F05 null-safety; (2) F20 bank import mapping; (3) red suite + orphan wiring; (4) R17 fail-open default; (5) W06/G3/S6/W1/W2 wiring; (6) evidence honesty; (7) external proofs. Items 1–4 and 6 addressed 2026-12-14 per header note; item 5 dispatched; item 7 remains the gate.
