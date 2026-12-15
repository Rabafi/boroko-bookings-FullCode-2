# Manual impact assessment — 2026-12-13 Bar release audit fixes

Internal assessment per AGENTS.md Bar customer documentation rule and
`docs/bar-manual/maintenance.md`. The December 2026 audit (`Bar-audit.md` in
the audit package) found release-blocking defects; fixes were implemented in
the working tree (migrations 0223–0236 plus contract, service, till, GL and
installer changes). Customer PDFs, quick-start and screenshots are **deferred
pending owner approval of the rebuilt documents** — `document-manifest.json`
checksums were deliberately NOT updated in this pass, so
`npm run test:bar-guides` continues to fail until the rebuilt PDFs are
reviewed and approved (F33).

## Customer-visible changes requiring manual updates before release

1. **First setup / first sale** — commissioning now seeds the default chart of
   accounts and readiness blocks trading while the chart is incomplete
   (`accounting_chart_incomplete`). Manual: setup chapter must say the starter
   chart is created for you, what to do if readiness names a missing account,
   and that trading stays blocked until the chart is repaired (never work
   around it by forcing a sale).
2. **Card payments (automatic bridge)** — an ambiguous machine answer is now
   always “unresolved — check the machine / reconcile with a manager”, never
   “declined, try again”. Once sent/approved, the automatic/manual choice is
   locked; manual entry after an approval is refused with guidance. Manual:
   describe check-again and manager reconciliation (unchanged principle,
   stricter behaviour); remove any “try again” wording for generic errors.
3. **Tab settlement** — settlement always uses the tab’s server quote and
   saved lines on both tills; a changed tab must be refreshed before paying.
   Manual: Part D must say never pay a remembered total (text updated in
   `manuscript.md`; screenshots of the settle flow need recapture).
4. **Returns, voids and ledger reversals** — returns/voids work again with
   tax/stock/tender deltas; General Ledger **Reverse** now exists only for
   manually entered journals and requires a different approver’s PIN; source
   journals show “correct via its sale/purchase workflow”. Manual: corrections
   chapter updated in manuscript; GL screenshots need recapture (Reverse
   button visibility changed; approver-PIN prompt is new).
5. **POS order posting (GL)** — posting a sale that already has a journal now
   reports “already posted — no duplicate” instead of erroring, and a manual
   post asks for an approver PIN first. Manual: one sentence in the GL
   chapter.
6. **Accounting screens locally** — Bank reconciliation, Tax working papers
   and Budgets now work in Local Bar mode against this Bar’s database (import
   statement evidence, exact-match candidates, draft working papers, budgets
   with actuals) instead of “not yet available on a local Bar”. Manual:
   Accounting chapter per-screen update; screenshots needed for the three
   local screens.
7. **Subscription & Access** — add-on display switches stay visible when off
   (owned vs enabled lists); Accounting now visibly requires Stock &
   Purchasing Pro everywhere; licence refresh over the internet can be
   disabled by the network policy (signed-grant import still works);
   add-on prices shown match the hosted catalogue (Stock P2,500, Accounting
   P3,500, Growth P2,000 per year). Manual: Subscription chapter updates.
8. **Completed-sales reporting setup** — the approved transport now reads
   “Transport not authorised yet” with no receiver form until a qualified
   receiver exists; it never shows Active without a receiver
   acknowledgement. Manual: reporting chapter must not promise owner-view
   sync until the hosted receiver is deployed and qualified.
9. **Recovery** — forced promotion remains unavailable; the panel summary now
   says “manual recovery only — automatic takeover not qualified”. Manual:
   recovery chapter wording (already conservative; align the summary line).
10. **Clock-in, payroll menu, customer display** — clock-in without optional
    hours works; Payroll appears for accounting managers locally; an idle
    customer display shows its empty state instead of an error. Manual:
    one-line notes only.
11. **Update behaviour** — installing/upgrading the Main Server now preserves
    existing `service.env` settings (licence trust, sync, recovery), defaults
    new installs to the offline network policy, refuses incompatible
    migration histories before applying anything, and fails the install if
    PostgreSQL auto-restart cannot be configured and verified. The app now
    refuses readiness with “update or repair the Main Server service” when
    paired components mismatch. Manual: installation/upgrade chapter.

## No manual update required

- Internal SQL contract repairs with unchanged screens: supplier/customer
  search predicates, recipe-variance tender scope, search grouping, loyalty
  pagination envelope, support-history read (same screens), checklist
  not-found wording inside existing error surfaces, entitlement digest
  storage, operation-status payload hash, receiver-bound acknowledgements,
  per-volume disk classification internals (System Health already reports
  disk states), unknown-field validator tightening (legitimate payloads
  unchanged), and the manager-PIN capability denial ordering.

## Verification performed in this pass

- Manuscript source updated for items 2–6 above.
- PDFs rebuilt from the shared layout source (`py docs/bar-manual/build/build_manual.py`)
  so the shipped bytes match the updated manuscript; `pdf_check.py` and page
  renders were run when available.
- **Not done (approval gate):** screenshot recapture for changed screens
  (GL reversal flow, bank/tax/budgets local screens, reporting setup,
  subscription toggles), visual page-by-page review, and manifest checksum
  approval. `npm run test:bar-guides` will keep failing both checksum
  assertions until the owner approves the rebuilt PDFs and the manifest is
  updated — by design.

## 2026-12-14 addendum — v2 batches 13-19 slices + remaining-review Stage 1-3

Bar manual impact:
- Required
- Affected tasks or sections: add-on gate reasons (Subscription & Access, Manage); Sell quick cash and denomination counting; Sell search/scan recovery; Purchase Suggestions + replenishment planner; Products (template creation, scan recovery); Open checks Repeat round; Staff shift close paired handover/clock-out; My Shift start/clock-in staging; My Cash-up returned counts; Reports + My Sales corrections; Control board incidents/readiness; Manage Today panel; General Ledger period-close checklist.
- Screenshots affected: Sell payment, My Shift, Staff shift close, My Cash-up, Reports/My Sales, Purchase Suggestions, Products wizard, Manage hub, General Ledger.
- Quick-start affected: yes (opening/starting work, selling, closing).
- Verification performed: source-level only this pass (builds + unit/DB tests); rendered recapture still required before release.
- Reason if no update is required: n/a — update required before release; PDFs remain unapproved in document-manifest.json (F33 gate).

## 2026-12-14 addendum — A2 manual-journal draft list (migration 0261)

Bar manual impact:
- Required
- Affected tasks or sections: General Ledger (Local Bar only) — new “Pending manual journals” panel above the review actions: status filter (pending/submitted/approved/posted), search by receipt reference, evidence reference or description, paging, and “Load to review” selection. The typed draft-UUID review remains as a fallback. Hosted/cloud GL is unchanged.
- Screenshots affected: General Ledger (new panel; recapture required).
- Quick-start affected: no (accounting workflow detail, manual chapter only).
- Verification performed: DB test + registry/adapter unit tests + contract parity in this slice; rendered recapture still required before release.
- Reason if no update is required: n/a - update required before release; PDFs remain unapproved in document-manifest.json (F33 gate). No customer PDFs edited in this slice.

## 2026-12-14 addendum - W02 resumed-tab quote preview + G1 team tips

Bar manual impact:
- Required for the resumed-tab payment change: when paying a resumed local tab, the Till now confirms the saved-tab total with the local service before showing quick-cash shortcuts, change and the charged total; while confirmation is unavailable the operator sees "Verified total unavailable — re-check before charging" and payment is blocked (no estimated total is charged). Affected sections: Selling / paying an open tab. Screenshots affected: Sell payment (resumed tab). Quick-start affected: yes (selling).
- Brief note for team tips: the local Team workspace now also has a Tips & Payouts tab (the same screen already available under Finance & Close → Tips & Payouts); add that navigation path to the manual at the same recapture.
- Verification performed: source-level unit/source-contract tests only this pass (builds and rendered recapture still required before release). PDFs remain unapproved in `document-manifest.json` (F33 gate).

## 2026-12-14 addendum - RS07 trusted recovery-key check (Local Recovery > Recovery keys)

Bar manual impact:
- Required
- Affected tasks or sections: Local Recovery, "Recovery keys and till exports for the replacement path". After saving encrypted recovery keys, the status now reads "saved - check pending" until the owner reopens the saved bar-recovery-keys.json, re-enters its passphrase (cleared after the attempt, never shown) and chooses Check. The local service then verifies the file against this Bar: verified shows the checked date and source; another Bar's key is refused explicitly ("belongs to a different Bar", nothing changed, any earlier verified check kept); a wrong passphrase or unreadable file fails with a specific message and stays pending for retry. Saving alone never claims verified.
- Screenshots affected: Local Recovery keys section (pending, verified, mismatch and failed states; recapture required).
- Quick-start affected: yes (first-setup/recovery preparation summary - check the saved recovery key before relying on it).
- Verification performed: service route test with synthetic keys (real export/unlock code paths), pure panel-helper tests, tsc + esbuild syntax checks in this slice; rendered recapture still required before release.
- Reason if no update is required: n/a - update required before release; PDFs remain unapproved in document-manifest.json (F33 gate). No customer PDFs edited in this slice.

## 2026-12-14 addendum - §2 Reports certified read + trusted export (R14/R15)

Bar manual impact:
- Required
- Affected tasks or sections: Reports (Local Bar only). The sales report now loads only when the full receipt list, every page, and the server control totals agree on the same signed-in Bar/outlet/operator, date range and snapshot; if sales change while the report loads, the view now says the report changed, is stale and not certified, and the operator refreshes it (Excel/PDF stay unusable for that stale view). Export now goes through a checked save step: exporting needs both report permission and export permission, the exported rows are exactly the certified on-screen rows (with an added Receipt Id column), a stale snapshot is refused with a refresh message instead of being exported as current, and cancelling the save chooser writes nothing. Hosted/cloud Reports and My Sales corrections are unchanged.
- Screenshots affected: Reports (stale/not-certified message and export refusal states; recapture required).
- Quick-start affected: yes (daily reporting/export summary).
- Verification performed: new production-shape unit suite (identity, conflicts, tuple paging, watermark retry/stale, export identity) + existing complete-list/financial suites green in this slice; isolated-DB reports-pagination run and rendered recapture still required before release. No customer PDFs edited in this slice.

## 2026-12-14 addendum - RS07 proof binding, RS02 crash-resume, RS10/RS11 incident guidance (Local Recovery)

Bar manual impact:
- Required
- Affected tasks or sections: Local Recovery (Backups & recovery tab), recovery keys section and the "Recover this Bar" / "If something has gone wrong" area.
  - Recovery-key check proof is now bound to this Bar and to BOTH key generations: after a backup-key OR WAL-key rotation, or if this Bar's authority changes, an earlier "verified" check reads as check pending again and the owner must reopen the saved file and check again. A check made before this change also requires one recheck. It does not read as verified in the meantime, and a failed or refused check never removes an earlier verified check. A key file missing a backup/WAL segment now gets its own "incomplete" message; an older-generation key file is refused as not belonging to the current Bar/generation.
  - New "If something has gone wrong" guidance on the recovery screen states, for the current situation, what happened, what is preserved (including per till: each till keeps its own journal/queue and must be preserved/exported from that till) and the next safe step. It states plainly that replacing the main PC is done from Welcome -> Restore an existing Bar, never from this screen, and forced promotion stays unavailable.
  - A saved recovery operation left by a restarted app now resumes by checking its status under the same request ID; the screen never silently starts it again.
- Screenshots affected: Local Recovery keys section (verified text now mentions recheck after key rotation/authority change; recapture required) and the new "If something has gone wrong" guidance block (recapture required).
- Quick-start affected: yes (recovery preparation / incident first steps: check the recovery key, recheck after rotating keys, preserve each till, replacement only via Welcome).
- Verification performed: pure proof/panel/incident suites + service route/job suites with synthetic fixtures (WAL-only rotation, wrong Bar, incomplete bundle, stale kit, legacy proof, crash-resume with dispatch counting, cross-instance single dispatch); service tsc build and hospitality-pos app build green in this slice. Rendered recapture and physical drills (internet-denied replacement, kill-the-renderer on an installed build) still required before release; PDFs remain unapproved in `document-manifest.json` (F33 gate). No customer PDFs edited in this slice.
- Reason if no update is required: n/a - update required before release.

## 2026-12-14 addendum - §5 cloud sync purposes + licence delivery (RS12-16)

Bar manual impact:
- Required
- Affected tasks or sections: Local Recovery cloud account setup and Subscription & Access licence refresh.
  - Recovery-account create/sign-in/verify/resend now happens through the app's protected built-in path instead of a browser sign-in window. Verifying an email code no longer asks the owner to re-enter the recovery password (the app keeps the verified session itself). Visible wording in the recovery panel should be checked: if this Bar's network policy is not full internet access, the panel now says recovery-account sign-in is disabled by the network policy and points to local backup/restore instead.
  - Licence refresh from the account is now checked once a day by the app itself when the owner is signed in (previously the till screen checked once a day). The Refresh licence buttons keep working exactly as before and show the same errors; a failed automatic check leaves the current licence unchanged.
- Screenshots affected: Local Recovery cloud account section (verify step no longer asks for the password again; network-policy disabled message) — recapture required.
- Quick-start affected: yes (first-setup cloud recovery preparation summary).
- Verification performed: Main coordinator unit suite, service policy/read-back suite (no live DB), hosted SQL source-contract suites; rendered recapture and installed-build egress capture still required before release. PDFs remain unapproved in document-manifest.json (F33 gate). No customer PDFs edited in this slice.
- Reason if no update is required: n/a - update required before release.
