# Evidence register

## 22 December repeated round provenance

`tests/bar-repeat-provenance-guard.test.mjs` covers conflicting sequences,
duplicate line identities and incomplete provenance. Physical two-till
acceptance remains pending.

## 22 December scanner keyboard controls

`tests/bar-scanner-keyboard-policy.test.mjs` checks focused control keys,
shortcut resets and Enter/Tab scan completion. Physical scanner and keyboard
acceptance remain pending.

## 22 December replacement recovery time

The wizard now requires explicit time entry and displays the device time zone.
`tests/bar-recovery-local-time.test.mjs` covers valid conversions and rejects
missing, invalid, repeated and nonexistent local times. Installed wizard
screenshots and PDF review remain pending.

## 22 December preferred supplier candidate

S40 captures the real preferred-supplier review dialog with fictional stock and
supplier data. The browser test checks denied access and an original-operation
retry after a lost reply. Reproduce the raw capture by setting
`BAR_PREFERRED_SUPPLIER_CAPTURE` to the desired raw PNG path when running
`node --test services/bar-local/tests/preferred-supplier-rendered.test.mjs`.
Run `node scripts/annotate-bar-preferred-supplier.mjs` for the annotation.
PDF placement and approval remain pending.

## 22 December stock expiry candidate

S39 captures the real read-only stock expiry review with fictional scoped lots.

S41 captures the real open purchasing review using a fictional partially received order. Reproduce it with `scripts/capture-bar-catalogue-purchasing.mjs` and `scripts/annotate-bar-catalogue-purchasing.mjs` using the local Chromium path. Focused tests reject changed scope, version, watermark and incomplete order details. Guide layout and approval remain pending.

S42 captures the slow-moving stock review using fictional recorded sales. The same capture script produces the raw image. Run `scripts/annotate-bar-catalogue-slow-movers.mjs` with Node to annotate it. Missing sale dates remain unknown. Guide layout and approval remain pending.
The focused tests cover reconciliation, missing dates, scope and changed
watermarks. Reproduce the captures with `node scripts/capture-bar-stock-expiry.mjs`
and `node scripts/annotate-bar-stock-expiry.mjs`. PDF placement and approval remain open.

## 22 December posted gross-profit candidate

S38 captures the real Today panel with fictional scoped briefing data and
expanded posted gross profit. The numbered annotations identify the profit,
revenue and cost comparison, and journal review controls. Reproduce with
`node scripts/capture-bar-posted-gross-profit.mjs` and
`node scripts/annotate-bar-posted-gross-profit.mjs`. PDF placement and approval remain open.

## 22 December supplier lead-time candidate

S37 captures the real read-only review component with fictional scoped purchase
orders and receipts. The raw and annotated images show the reviewed window,
supplier median and expanded source orders. Reproduce them with
`node scripts/capture-bar-supplier-lead-time.mjs` and
`node scripts/annotate-bar-supplier-lead-time.mjs`. PDF layout and approval remain open.

## 22 December daily count candidate

S36 shows the blind sheet and reviewer shortlist in an isolated component
fixture. The PostgreSQL test verifies stable selections, permission boundaries,
observation linkage and recount conflicts. The rendered test verifies retry of
the original operation. Reproduce the annotation with
`node scripts/annotate-bar-daily-count.mjs`. PDF review and approval remain open.

## 22 December reviewed cash briefing candidate

S35 captures the Today component with fictional, scoped cash-up evidence. The rendered test verifies the visible difference and permission boundary. The raw and numbered annotated captures are review assets. PDF layout, approval, packaging and offline guide access remain pending. Reproduce the annotation with `node scripts/annotate-bar-cash-briefing.mjs`.

## 22 December source review

The revised manuscript and quick-start describe price checks, scan quantity, product templates and local licence recovery. Local fixture screenshots and test logs are in [the engineering evidence](../engineering/bar-master-2026-12-22/checkpoint.md). The price-check capture uses a minimal fictional harness and is not an approved customer screenshot. The styled product preview capture is also source evidence pending guide review.

The approved PDF pair is unavailable in this checkout. Updated page layout, captions, guide packaging and offline open/save remain unqualified. Existing approval hashes are unchanged.

Documented version: **1.5.7**  
Review date: **06 October 2026**  
Operating mode: **Bar**  
Operating system documented: **Windows desktop**  
Included packages assumed for customer use: **Stock & Purchasing Pro, Accounting & Workforce, Growth & Multi-outlet**  
Demonstration outlet: **Main Bar with fictional data**

## Role journey verification

| Role | Opening / Till | Sale / receipts | Corrections | Tabs | Cash-up |
|---|---|---|---|---|---|
| Cashier / bartender | **My shift** → **Start your shift** → **Start my shift**; the shared Till dialog asks **Who is taking this order?**, **Staff PIN**, **Unlock Till** | **Sell**; **My sales** shows the cashier’s own PIN-verified history; a saved row or receipt detail opens the shared **POS Receipt** overlay with **Print receipt** | **My shift** → **Request sale correction**; the operator completes **Reason and detail** and asks an approver to enter **Authorised approver PIN** and choose **Ask approver to confirm** | **Open tabs** → **Resume tab →**; split/transfer controls are in the tab detail | **My Cash-up** → **Submit cash-up for review**; the operator sees **Awaiting review** or **Returned for correction** |
| Manager / supervisor | **Manage** → **Shifts & cashiers** for staff/attendance; manager can use the same **My shift** route where assigned | **Sales** (authorized manager or finance access) → matching receipt row or **Open receipt …** detail → shared **POS Receipt** overlay → **Print receipt** | **Sales** → receipt detail; the manager uses the visible approval/void control and Manager PIN where the correction is authorised | **Open tabs** for tab ownership, split, transfer and recovery | **Cash & close** → **Refresh** → review **Expected cash**, **Counted cash**, **Variance** and **Cash-up evidence** → **Return for correction** or **Approve & close shift** |
| Stock user | Not a stock-user responsibility unless the role is also assigned a till | **Products** and **Stock**; no payment or cash-up route is assumed from stock permission alone | No correction route unless separately granted | No tab route is assumed from stock permission alone | No cash-up route is assumed from stock permission alone |
| Finance user | Not a till-opening responsibility unless separately assigned | **Sales** for tender and exception evidence; the included **Accounting & Workforce** destinations cover expenses, supplier bills, ledger, reconciliation, payroll and statements | Approval depends on the assigned correction capability and Manager PIN; package access alone is not approval | No tab route is assumed from finance permission alone | **Cash & close** when review permission is assigned; otherwise the finance user receives the approved evidence rather than taking over a cashier’s submission |

These routes are written from the current visible Bar components and role fixtures. The signed-product assumption and included Accounting & Workforce package are recorded above; activation mechanics remain outside the customer guide. A package, role permission and outlet assignment are separate checks. A visible destination is not proof that every action inside it is allowed.

## Workflow evidence

| Workflow | Build / role / package | Source evidence | Runtime verification | Screenshots | Remaining gaps |
|---|---|---|---|---|---|
| Product identity and first launch | 1.5.7 / manager / base Bar | first-launch component, product identity and Bar layout | isolated first-launch capture with fictional state | S00 | provider supplies the signed installer and final supported OS/hardware list |
| Workspace and counter sale | 1.5.7 / cashier / base Bar | HposLayout and HposTerminal | cashier fixture with populated basket, tender controls and completed receipt response | S01, S09, S17 | physical payment terminal and receipt printer need site acceptance |
| Shift opening and Till unlock | 1.5.7 / cashier / base Bar | HposMyShift and HposTillOperatorDialog | Start my shift and Unlock Till states rendered with fictional Mpho K. | S07, S08 | customer staff accounts and local PIN policy are site-specific |
| Own sales and receipt detail | 1.5.7 / cashier / base Bar | HposMySales, HposReports and POSReceipt | cashier historical My sales row and detail print routes open the shared POS Receipt overlay; historical row/detail routes tested with the print bridge and zero business mutations | S17, S18 | physical printer acceptance remains site-specific and is not claimed by component tests |
| Sale-correction request and approval boundary | 1.5.7 / cashier and manager / base Bar | HposReports correction mode, receipt detail and correction contract | cashier request screen rendered; manager controls inspected in Sales detail source | S10, S19 | live approval with customer staff accounts remains site acceptance |
| Open tabs, split and transfer | 1.5.7 / manager / base Bar | HposOpenChecks and tab mutation contracts | populated tab fixture; split and transfer dialogs captured as enlarged crops | S05, S13, S14 | live two-terminal concurrency remains site acceptance |
| Settlement uncertainty | 1.5.7 / operator / base Bar | HposTerminal pending envelope and original-attempt controls | settlement recovery route inspected separately from Open tabs recovery | none | no separate settlement-uncertainty screen was asserted in the Open tabs unresolved list |
| Split/transfer recovery | 1.5.7 / manager / base Bar | HposOpenChecks recovery panel and tab recovery contract | recovery harness shows Unresolved operations, Check status, Retry original and corrected-attempt choices | S15 | live outage/restart drill remains site acceptance |
| Products and availability | 1.5.7 / manager / base Bar | HposMenu and product data contract | populated Products fixture | S02, S20 | final catalogue and price approval are business-owned |
| Stock delivery and counts | 1.5.7 / stock manager / base Bar | HposStock and stock-state helpers | delivery, product edit and individual count forms rendered; explicit zero and Count All labels inspected | S03, S20, S21, S22, S26 | physical counting and hardware scanning need site acceptance |
| Operator cash-up | 1.5.7 / cashier / base Bar | HposMyCashup | cashier fixture shows blind Physical cash counted (P), Submit cash-up for review, Awaiting review and clock-out path | S23 | physical drawer round remains site acceptance |
| Manager cash-up review and closure | 1.5.7 / manager / base Bar | HposCashClose and cash-up proof contract | review, evidence and approval states rendered with fictional submission | S24 | live drawer evidence and approval policy remain site-specific |
| Sales reports and historical receipt printing | 1.5.7 / authorized manager or finance / base Bar | HposReports and shared POSReceipt | Sales row and Receipt & audit trail detail open the saved receipt for printing; behavior tests observe no business mutation | S10, S29 | physical printer acceptance remains site-specific |
| Attendance and handover | 1.5.7 / manager / base Bar | HposTeam and attendance kiosk | source and visible manager controls inspected | none | live attendance PIN and handover policy remain site-specific |
| Printer, drawer, scanner and customer display | 1.5.7 / manager / base Bar | settings and device components | configuration labels and troubleshooting controls inspected | S06 | physical hardware compatibility and test printing remain site acceptance |
| System Health, audit and support | 1.5.7 / manager / base Bar | support bundle scrubber, health and audit components | Manage fixture and source review | S06 | provider contact details were not invented; use the support contact supplied with the signed installation |
| Bar setup readiness | 1.5.7 / manager / base Bar | setup-readiness route and checklist component | readiness destination inspected in the current Bar source | none | customer data and final readiness state are site-specific |
| Accounting & Workforce daily use | 1.5.7 / finance / included package | Accounting, expenses, supplier bills, ledger, reconciliation, statements and payroll destinations | expense and finance permission states rendered; daily destinations inspected in source | S12 | live finance data and approval roles remain customer-specific |
| Stock & Purchasing Pro | 1.5.7 / manager / included package | supplier, purchasing, receiving, lot/expiry, recipe and variance destinations | package access tile and source contracts inspected | S06 | package-specific supplier and lot screens need live acceptance before a customer relies on them |
| Growth & Multi-outlet | 1.5.7 / manager / included package | customers, loyalty, vouchers, promotions, outlets and growth reporting destinations | Customers & loyalty fixture rendered; other package tiles inspected in source | S06, S11 | voucher, promotion and multi-outlet live setup remain site acceptance |
| Offline and reconnect | 1.5.7 / operator / base Bar | architecture, queue and recovery contracts | manual matrix checked against current controls; no production outage simulated | S15 | real device outage, restart and restore drill remain site acceptance |
| Packaged Bar guides | 1.5.7 / authenticated Bar user / base Bar | HposLayout -> HposNav Bar-only top-right profile menu -> HposBarGuidesPanel, plus barGuides manifest, fixed preload bridge, main-process allowlist and electron-builder resources | existing local package evidence refers to the pre-candidate guide pair; candidate v2 (manual 56 pages, quick-start 5 pages) has not been packaged or promoted | none | cashier UI open/save offline smoke remains pending because the Windows Computer Use helper failed during initialization and a direct Playwright launch of the packaged executable failed before a window opened |

## Evidence classes

- **Source** — implementation or acceptance-contract inspection.
- **Component** — current Bar React component rendered with fictional IPC fixtures.
- **Harness** — recovery or permission state rendered by the isolated demonstration harness.
- **Device** — physical hardware or live multi-terminal check.

This package contains source, component and harness evidence. It labels device, deployment, installer-distribution and live concurrency checks as remaining acceptance work instead of presenting them as verified customer facts.
## Candidate v2 manual impact and evidence (2026-10-06)

Candidate revision: `bar-manual-2026.10.06-candidate.2` and `bar-quick-start-2026.10.06-candidate.2`. The manual impact is **Required** because current signed-peer identity-conflict recovery and historical receipt-print paths are customer-visible Bar workflows. Candidate v2 is awaiting content and visual approval; no candidate file has been copied to the official manifest, canonical PDF directory or packaged guides.

| Workflow | Current evidence | Runtime verification | Candidate screenshots | Remaining gates |
|---|---|---|---|---|
| Signed-peer identity conflict recovery | `meshQueueMerge.js`, `meshState.js`, `HposSystemHealth.jsx`; actual isolated merge/store/diagnostic snapshot | pending=1, failed=0, quarantine=1 for identity conflict; ordinary replay failure produces pending=0, failed=1; UI regression asserts Network note and no Failed operations/Retry/Clear on identity case, and Retry/Clear only on ordinary failure | S27 and S28, generated from actual isolated merge/store/diagnostic output | content approval; separate disposable SQL proof and packaged offline cashier open/save acceptance remain open |
| Cashier historical receipt | `HposMySales.jsx`, shared `POSReceipt.jsx` | My sales row and detail both invoke `receipts.printCurrent`; test observes no sale, payment, void, return/refund or inventory mutation | S18 | physical printer acceptance remains site-specific |
| Authorized Sales historical receipt | `HposReports.jsx`, shared `POSReceipt.jsx` | manager PIN-gated Sales row and detail both invoke `receipts.printCurrent`; test observes no business mutation | S29 | physical printer acceptance remains site-specific |

The ordinary replay-failure state is documented separately: it appears under Failed operations and has manager Retry/Clear controls. Identity quarantine does not create that row, does not automatically pause normal sync/replay, and has no quarantine Retry/Clear controls. Support escalation uses System Health > Sync & queue > Other tills on this network; App issues > Send problem to support sends a device status summary.


## 2026-10-08 — Accounting export completeness candidate v6

Manual impact is **Required**. The Bar Accounting add-on now blocks incomplete AP, bank, and tax exports with server reason codes and recovery guidance, and server-side default export permissions are explicit. Candidate task BAR-DOC-123 documents the operator response through the normal approval and source workflows. It does not claim external supplier confirmation, external bank evidence, statutory filing, or professional tax review.

The isolated candidate pair is in docs/bar-manual/build/remediation-candidate-2026-10-07-accounting-v1/. The manual is 69 pages (SHA-256 0f3616fd570116a35f0b8ecf2c1e5a7a0508e10f19cec12bae446d66149cff43); the Quick Start is 5 pages (SHA-256 541f64c32d3abe46dca13747e3c21fc85d8e7b336307c674e29d5938c297c880). Quick Start task wording is unchanged; manual page references were refreshed for repagination. Candidate screenshots and H5/S30 rows are recorded in coverage.csv and screenshots.csv.

Full final-hash render inventory is 69 manual pages, 5 Quick Start pages, and 7 contact sheets. Candidate structural/content checks pass; new manual p. 57 and Quick Start p. 5 were visually inspected. QA details and exact official/canonical hash differences are in docs/audits/2026-10-07/accounting-remediation/evidence/bar-guide-candidate-qa.json.

Actual local win-unpacked Electron package, authenticated disposable cashier: both candidate guides opened and saved offline through packaged preload/IPC; the saved bytes matched the candidate package hashes. The cashier fixture did not render the Help & guides menu, so the menu click itself is not verified. This package used candidate PDFs, remained unsigned and unpublished, and does not prove the approved guide pair is packaged correctly.

Approval is pending. Official manifest, canonical PDFs, and the pre-existing package copies were not replaced. Existing official checksum mismatch remains a release gate.
## 2026-10-12 — General ledger replay and trial-balance follow-up

Manual impact is Required. The replay notice now uses the actual raw RPC response as well as legacy envelopes. The paged journal response supplies no trial balance; the renderer now reads authoritative balances separately and refuses to describe missing totals as zero. The customer wording and exact remaining candidate/release work are in remediation-impact-2026-10-12-ledger-verification.md. Candidate v10, canonical PDFs, manifest and packaged guide pair are preserved. The attempt10 replay screenshot is diagnostic evidence only because it still shows the old zero-balance bug; final corrected captures are being verified in attempt11. No human guide acceptance, PDF promotion or offline packaged-menu acceptance is implied.

### Final 2026-10-12 ledger evidence

Attempt11 passed and its raw screenshots were visually inspected: electron-pos-to-gl-posted-journal-20261012-attempt11.png shows the retained receipt R-0001 journal with BWP 12.34 cash debit / revenue credit; electron-pos-to-gl-post-retry-20261012-attempt11.png shows the duplicate notice in the viewport and verified BWP 2,833.68 trial-balance totals. Both live in docs/audits/2026-10-08/accounting-independent-review/evidence/. Maintained rendered gate passed; focused checks passed 50/50. Final customer wording is authored in remediation-impact-2026-10-12-ledger-verification.md. Incorporation/annotation/rebuild/review and existing human approval/package/offline guide gates remain pending; no approved PDF, manifest or package was changed.

## 2026-10-12 — candidate v11 exact-pair review and maintained behavior result

BAR-DOC-082 now incorporates the verified attempt11 replay/Trial balance guidance. The final unapproved candidate pair is Manual (84 pages, SHA-256 E8EEA0C2295DEC9AF57621E6AECFEC18CF7E90DB7E8CF0CA2B4F1527EBBCA145) and Quick Start (5 pages, SHA-256 58917A6F0AFAF2518DB12F24CF6A460EE6F3BC562F1047B260F075ADE092BA0B). Exact structural and page-count evidence is in docs/bar-manual/build/remediation-candidate-2026-10-12-v11/evidence/pdf-verification-v11-final.json. Internal visual review of all pages is in evidence/visual-review-20261012.md. The first v11 cover's revision-10 label was corrected before this final pair was rebuilt.

The maintained npm run test:bar-guide-behavior result is 38 total, 34 passed, 4 failed, 0 skipped, exit 1. The failures are: a simulated journal recovery test stopped because its mock account list was empty; two scratch-document assertions saw a six-page Quick Start where that separate draft expects five; and a modifier component fixture observed NaN for one price and omitted a second option. Exact details are in evidence/test-bar-guide-behavior-20261012-result.md. This is a failed mocked/component-and-PDF gate, not real operator acceptance.

Approval remains open. V8R2-03, V10-SCOPE-01, V9-02 owner/cashier/bartender usability, four behavior failures, official manifest approval, package parity, released-binary applicability, and ordinary cashier visible offline open/save for both approved PDFs remain open. No official guide, manifest, package or installer was changed; no candidate was approved or promoted. Universal ledger source coverage remains unknown and fail-closed.


## 2026-10-12 - candidate v11 behavior repair superseding result

The earlier candidate v11 maintained behavior result of 34/38 is preserved in its failure report. After separate reproductions, the maintained npm run test:bar-guide-behavior gate passes 39/39 with zero failures/skips and exit 0. Logs and root-cause analysis are under docs/bar-manual/build/remediation-candidate-2026-10-12-v11/evidence/isolated-regressions-20261012/. The exact v11 PDFs, BAR-DOC-082 coverage row, attempt 7/11 screenshot rows, canonical PDFs and official manifest remain unchanged. This is not real Electron/operator or cashier package acceptance. Owner scope/usability, formal approval, package parity and offline Help & guides remain open.

22 December 2026: Sales suggestions, alternative selection and briefing comparison instructions added to the manuscript. Fictional screenshots, visual PDF review and packaged offline verification remain open. See remediation-impact-2026-12-22-briefing-suggestions.md.

22 December 2026: Candidate captures S31 and S32 were made with fictional isolated components and annotated with numbered callouts. S31 shows Today and Review sales. S32 shows the alternatives dialog. The captures are partial component views and await guide layout and approval. Reproduce with the two rendered tests and scripts/annotate-bar-review-captures.mjs.

22 December 2026: Recurring expense review, payroll source changes and supplier credit-note review instructions were updated. The recurring workspace and recovery control require fictional captures, visual guide review and packaged offline qualification. The approved guide manifest remains unchanged. See remediation-impact-2026-12-22-accounting-review.md.

22 December 2026: Candidate S33 shows the expanded four-weekday comparison with fictional records. Its raw and annotated images are in the 22 December engineering guide captures. The comparison requires matching recorded closed-shift windows and may be unavailable. The narrow-screen keyboard recovery check passed with forced colours and enlarged display. Independent usability, screen-reader, approved PDF and packaged guide checks remain open.

22 December 2026: S44 captures the rendered price reversal review with a fictional source operation, current and restored price, reason and separate manager approval control. Reproduce the raw and numbered annotated files with `BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH` set to an installed Chromium executable and `node scripts/capture-bar-price-reversal.mjs`. The isolated rendered approval, lost-reply and scope-switch tests pass. The capture is a component view awaiting guide layout, visual PDF review and approval. No approved guide or manifest was changed.

22 December 2026: S45 shows the fictional posted expense comparison, positive weekday median and source journal link. Reproduce the raw image by setting `BAR_EXPENSE_BRIEFING_CAPTURE` to `docs/bar-manual/assets/screenshots/raw/45-posted-expense-briefing.png` and running `node --test tests/bar-briefing-expense-rendered.test.mjs` with an installed Chromium path in `BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH`. Run `node scripts/annotate-bar-expense-briefing.mjs` for the annotated image. The isolated rendered source-link check passed. Approved guides and manifest remain unchanged.

22 December 2026: S47 shows the fictional post-count reviewer evidence.
The isolated rendered check passed and confirmed that the evidence is absent
before counting and from the blind sheet. The capture awaits guide approval.
See `remediation-impact-2026-12-22-count-selection-capture.md`.
# Stock movement review candidate

S46 shows the isolated HposStock movement dialog with fictional scoped history. The candidate capture awaits guide approval. The focused projection and rendered tests cover bounded evidence and read-only display. See `remediation-impact-2026-12-22-stock-movement-review.md`.

The 0293 and 0294 source changes add replenishment paging and optional reconciled direct-product comparisons. The manual describes the coverage limits and the separate guarded server upgrade. Updated screenshots and installed review remain pending.

22 December 2026: S48 shows fictional recorded depletion and unavailable forecast coverage. S49 shows the local owner’s licence consent form. Both were captured in isolated rendered tests and annotated in the margin with `node scripts/annotate-bar-licence-stock-review.mjs`. The captures await guide approval.

23 December 2026: S50 shows the real LocalSlowMoverReview component inside a Reports card with fictional scoped stock and direct-sale records. The raw and annotated images were visually inspected. The review window, refresh control and evidence limits are visible. The isolated browser regression also covers stale watermarks, wrong scope and late replies after an outlet switch. The image is a component fixture, and installed guide access and approval remain pending. Reproduce candidate captures with `node docs/bar-manual/build/capture_local_slow_movers.mjs`; outputs stay in `.tmp/bar-slow-mover-capture/`.

23 December 2026: S51 shows the actual replacement wizard with a fictional unavailable escrow session. The local rendered fixture confirms the warning and disabled Start isolated import action. Reproduce with `node docs/bar-manual/build/capture_replacement_escrow_warning.mjs`; outputs stay in `.tmp/bar-replacement-escrow-capture/`. The capture contains no business details or recovery keys. Approval and installed guide access remain pending.

## Bar product card keyboard focus

S52 records the scoped Bar card with fictional long text. Chromium checks cover keyboard activation, focus and wrapping in normal and forced colors, with Restaurant mode unchanged. Physical accessibility and editorial approval remain open.

## 23 December 2026 — Shared Till keyboard and readiness guidance

The Shared Till dialog was exercised with fictional staff in isolated Chromium. Bar focus stays inside the dialog, keyboard PIN entry and deletion work, and Escape respects the busy state and restores focus. Restaurant behavior is unchanged in the fixture. S53 shows the current dialog with masked fictional PIN entry. Physical screen-reader review remains outstanding.

Ready to trade guidance distinguishes unknown evidence from a confirmed blocker and directs an explicitly blocked accounting chart to an authorised finance operator. Refresh after reviewing the local service or chart. S54 shows a failed local readiness read and S55 shows a confirmed empty catalogue. These are isolated fictional component captures. Their source and output hashes are in `assets/screenshots/shared-till-readiness-capture-20261223.json`. Reproduce with `node docs/bar-manual/build/capture_shared_till_readiness.mjs` and an installed Chromium. The script writes only to a new named directory under `.tmp`. PDF pagination, visual approval and packaged guide checks remain outstanding.

## 23 December 2026 — Today report time zone review

The local Today briefing displays the checked time and calendar labels in the verified business time zone. Focused tests cover different local dates, daylight-saving boundaries, invalid zones and future timestamps. S31 shows the checked-time location and displayed zone. A new physical-site time-zone check remains part of qualification.

## Till suggestion device scope

Suggestions now require the current device to match the scoped local evidence. Missing or mismatched evidence hides suggestions. S32 still represents the available-alternatives dialog. Focused tests passed 6/6. See `remediation-impact-2026-12-23-till-suggestion-scope.md`.

## Outlet trading calendar draft review

S56 shows the actual local owner editor and preview with fictional hours. Raw
and numbered annotated captures were visually reviewed. Image and source hashes
are in `assets/screenshots/trading-calendar-capture-20261223.json`.
Reproduce with `node docs/bar-manual/build/capture_trading_calendar.mjs
.tmp/bar-trading-calendar-capture-<new-name>`. The fixture makes no writes or
live requests. The draft distinguishes planned hours from observed opening and
stock availability. Installed review and independent guide approval remain open.
## Shared Till keyboard and licence delivery review

The v2 S53-S55 images replace the candidate catalogue entries and include the
current keyboard helper in their source fingerprints. S57 shows a fictional
prior verified licence and a failed renewal. Raw and annotated images were
visually inspected. Their manifests record source and image hashes. The
fixtures use no live service and do not prove a staged licence receipt.

The unapproved status-20261223-reviewed-v2 draft has 26 manual pages and three
Quick Start pages. Manual SHA-256 is
c581ce81900ae7a0ab84745030d63b3868c639bd9eb350b812bbd7c9db272c8c.
Quick Start SHA-256 is
a70227e4faf42f27136de6c6c495fe96a0875f86ef6127437b890891d25ff3f8.
Manual pages 3, 11 and 22-26 and all three Quick Start pages were rendered and
visually reviewed. The owner status guidance is on page 11 and S57 on page 26.
The screenshots need PDF zoom for small text. The draft has outlines and every
page is marked unapproved. Focused draft and capture tests passed. Independent
operator review, approval, packaging and installed offline access remain open.
The approved manifest was unchanged and canonical PDFs were absent.

S58 records the visually reviewed synthetic payment recovery guard. Its source
and image hashes are in `assets/screenshots/payment-recovery-capture-20261223-v1.json`.
The mounted fixture covers a lost response and the original operation identity.
Independent approval and installed verification remain open.

The unapproved payment-review-20261223-v4 drafts contain 27 manual pages and
three Quick Start pages. Their SHA-256 values are recorded in the QA report.
The payment capture and all Quick Start pages were visually reviewed. The
drafts remain outside the approved document locations and require independent
review before packaging or installed guide qualification.

S59 records the visually reviewed synthetic Practice setup with product styles. Source and image hashes are in `assets/screenshots/practice-controls-capture-20261223-v1.json`. The visible banner and reset controls are covered by a rendered regression. Independent guide approval and installed verification remain open.

The 24 December profit-evidence pagination change preserves the existing Today
controls and the guidance for unavailable evidence. Focused tests cover complete
large result sets and rejected changed or duplicate pages. No screenshot or
quick-start wording change is required for this internal retrieval change.

The Manager PWA can validate and display a proposed v2 accounting snapshot.
The current producer still publishes v1, so no customer workflow has changed.
When v2 is enabled after receiver and consent qualification, update the phone
reporting guidance and approved guides to explain covered and unavailable
expense, profit and product figures. Independent review remains required.

### Staff clock-in and Till unlock, 26 December 2026

Draft guidance now covers selecting a staff account in Unlock Till and recording the signed-in operator’s attendance in My Shift. The focused roster checks passed 3/3, including source-level request fencing. Existing S53 is a dialog reference and needs recapture against the changed candidate. Independent approval and packaged offline verification remain open. See `remediation-impact-2026-12-26-staff-clock-in.md`.

### Products price tools, 26 December 2026

Draft guidance points owners to More and the verified recent batch picker. Focused history and component parsing checks passed 3/3. Capture the dialog and history states with fictional data before independent approval. See remediation-impact-2026-12-26-product-price-tools.md.

### Settings, Today and Sell, 26 December 2026

Draft guidance covers Practice, the trading-hours editor, current Today metrics and previous-day briefing, Sell display and suggestions, and manager PIN cancellation. Source behavior was inspected. New captures and independent approval remain pending. See remediation-impact-2026-12-26-settings-today-sell.md.

### Synthetic Bar review, 27 December 2026

The [review set](assets/screenshots/review-20261227/manifest.json) records raw and
numbered annotated captures of Today, Sell, product price review and Devices at
1366 × 768. Focused mounted tests also exercised narrow and 125% zoom layouts.
The screens use fictional local responses. Installed behavior, physical hardware
and independent guide approval remain open. Approved PDFs and manifest are unchanged.
The capture tests accept `BAR_SYNTHETIC_CAPTURE_RUN` with a new run name. The
annotation script refuses to overwrite its review directory.
After capture, the briefing retry confirmation was updated to disclose the
saved accounting consent. The capture manifest retains the source hashes from
the review set. The Today layout shown was unchanged.

### Cloud Sync connection guidance, 29 December 2026

The draft guides describe the owner connection code, approval and reporting
enablement. The server-provisioned receiver is optional. New screenshots,
independent guide approval, packaging and installed offline checks remain open.
