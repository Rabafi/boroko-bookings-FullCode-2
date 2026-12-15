# Bar manual impact record

## 4 December 2026 — EV-316 first-run cloud-recovery guidance

- Manual impact: required before customer release. The existing Bar Main Server setup screen now directs the newly created owner, after local sign-in, to Manage → System Health → Local Recovery for optional cloud-recovery setup. It explains that local trading works offline and the service must confirm a complete recoverable backup before the Bar can be called protected.
- No customer page or navigation was added. The customer manual, quick-start, screenshots, document manifest/checksum and packaged offline-guide checks remain deferred under the user's explicit instruction. No cloud account, backup or restore was configured or exercised.

## 4 December 2026 — Rabafi Pub desktop regression repair

- The original Sign In, Sell, Products, Open Tabs, Staff Shift Close and Manage screens use the saved local Bar authority. The header identifies the local database. A verified empty catalogue directs authorised users to Products, while failed reads keep sales paused. Manage requires confirmation from the local manager PIN service. Product recovery checks the original operation before allowing another save.
- Review the affected manual wording and screenshots before customer release. PDF, quick-start and packaged guide changes remain deferred.

## 30 November 2026 — EV-295 recovery sign-in persistence

- Manual impact: **required before customer release**. The existing cloud-recovery owner sign-in can now be restored after reopening the app on the same Windows user account. Its access/refresh tokens are encrypted with OS-backed Electron `safeStorage`, remain in the main process and are removed when the owner signs out. If secure storage is unavailable, sign-in is refused rather than saved unprotected. This does not mean the Bar is linked or backed up; owners must still confirm the authenticated recovery status and first server-acknowledged recoverable point.
- The approved manual, quick-start, screenshots, manifest/checksum and offline guide packaging remain pending at the user's explicit direction. No customer account, cloud link, backup or restore was changed or exercised.

## 30 November 2026 — EV-294 source hardening

- Manual impact: **required before customer release**. The existing Cash & Close report now labels recipe-derived comp cost as an estimate and reserves “posted COGS” for complete frozen stock-movement cost evidence. The existing Local Recovery flow may retain complete cloud artifact groups encrypted in a recovery set, but explicitly says this is not import or reconciliation; external assets remain unattached, till and pending operations unresolved, and activation blocked. A till export's signed watermark is not proof that no later offline journal frames exist, so status now keeps full till coverage unknown until independent latest-watermark evidence exists. These distinctions affect operator interpretation and need corresponding wording/screenshots in the approved manual.
- Local Recovery and catalogue-import status now ignore responses from a prior Bar/outlet/operator/device scope. No new screen or navigation was added.
- Customer manual, quick-start, screenshots, checksum/manifest and packaged offline-guide verification remain **pending by the user's explicit deferral**. No customer operation, recovery or migration was performed.

## 30 November 2026 — EV-293 source/build reconciliation

- Manual impact: **required before customer release**. Existing Stock Pro controls cover case-to-pour conversion, blind partial-bottle counts, measured quantity and Pula cost variances, reasoned manager disposition, and exact sale-line/lot links for complimentary drinks. A comp is an approved 100% sales discount with tax removed and zero due; only actual frozen stock carrying cost is a COGS expense, and only after the business maps the existing Inventory and COGS accounts. The operator guidance must make clear that menu value is discounted while consumed inventory has a separate cost.
- The existing Cash & Close screen ties report approval/export to the saved snapshot. Manual card/mobile comparisons are not provider settlement confirmation. The Welcome screen's existing blank-PC path now guides authenticated cloud sign-in, verified Bar/restore-point selection, separate-key package preparation and handoff to isolated recovery. It refuses incomplete external-file/till/pending-operation evidence. New-Bar post-setup login now offers an owner and `backup.manage` gated shortcut to the existing Local Recovery setup; cloud backup remains unavailable/unprotected until a server-confirmed package exists.
- No customer screen or navigation was replaced. The approved customer manual, quick-start, screenshots, document manifest/checksum and packaged offline-guide verification remain **pending by the user's explicit deferral**. No comp, stock count, close/export, cloud restore, database migration or physical recovery was performed. Modern and Legacy source builds passed; they do not establish installed behavior.

## 30 November 2026 — EV-292 existing workflow corrections

- Manual impact: **required before customer release**. The original Stock Pro liquor-loss view now exposes exact, verified ordinary-sale and comp recipe component to stock-movement to bottle-lot links, including frozen quantity/cost and the comp reason/approver. Historical rows without provable component identity are labelled unavailable. The separate existing comp workflow remains a manager-approved 100% sales discount with zero due and the user-selected tax removal; actual frozen inventory cost is separately treated as COGS only when the business maps its accounts.
- The existing Cash & Close recovery path now refuses to treat a repeated predecessor approval ID as a successful supplemental approval. The original Settings guidance explains that an approved discount can cover the full item menu value. Local Bar owner SMTP setup now uses the same `settings.manage` capability already exposed by the original Settings page; receipt readiness and delivery continue to use the protected per-Bar configuration. Modern/Legacy customer display and prep board errors are now distinguishable from confirmed idle/empty states, and genuine Restaurant/Lodge display read failures reach the existing retry/error UI.
- The existing Welcome replacement import now reports the service’s saved `request_id` rather than looking for an unavailable `job_id`. No page or route was added. Customer PDF/manual, quick-start, screenshot, manifest/checksum, and packaged offline-guide edits remain **pending by explicit user deferral**; complete those before release. No live Bar, email, display, cash close, count, comp, restore, or journal operation was performed.
- Acceptance boundary: EV-292 source builds passed for Modern and Legacy and staged migrations 0187/0188 matched source hashes. The migrations are unapplied and the running app/service was not restarted; source/build does not establish customer-visible installed behavior.

## 29 November 2026 — EV-290 existing Sell comp wording and access

- Manual impact: Required before release. The existing Sell action is now available to a normal Till operator but still requires a different authorized manager's PIN. The existing dialog states that the comp uses a 100% discount, removes tax, creates zero payment due, and tracks actual stock cost separately as COGS/inventory. This changes an operator-visible permission and workflow explanation; update the approved Bar manual, quick-start, screenshots, manifest/checksum and packaged offline guides when the user reopens that deferred work.
- No new screen, route, page, or navigation was added. No real sale or accounting mapping was entered. PDFs and customer guides were not edited, as deferred.

## 29 November 2026 — comp recipe evidence, discount approval and report evidence recovery (EV-289)

- Customer impact: the original Stock Pro recipe-variance and count-reconciliation view now distinguishes approved comp depletion using its exact immutable stock-movement links. Incomplete comp approval/movement evidence blocks the affected report. Ordinary manual and promotion discounts use the local quote's authoritative different-manager approval decision; the manager may authorize up to the item's full menu value. A separate comp remains a 100% menu-value discount with tax removed and zero due, while actual inventory carrying cost is posted to COGS only after the business maps its COGS and Inventory accounts.
- Customer impact: the original Cash & Close report can append a new independent manager approval to an already approved snapshot only when required manual card/mobile comparison or the unverified-settlement acknowledgement was missing. Existing statement amounts and approvals stay immutable. Export remains disabled until required evidence is complete and tied to the exact current snapshot. Manual comparison remains separate from provider settlement confirmation.
- Manual decision: customer manual, quick-start, screenshots and packaged-guide updates are deferred by the user's explicit instruction. Before release, update the approved manual and quick-start, capture the affected original screens, refresh document checksums, verify that ordinary authenticated Bar users can open/save both guides offline, and confirm the approved guides are packaged with Hospitality POS.
- Acceptance boundary: EV-289 is source work only until the affected Modern/Legacy builds are completed and their staged artifacts are verified. Migrations remain unapplied; no comp, discount, cash close, export, customer transaction or installed workflow was exercised.

## 28 November 2026 — new-Bar cloud recovery setup guidance (EV-287)

Manual impact: **required before customer release**. The original Welcome setup now directs the local Bar owner, after sign-in, to the existing Local Recovery flow for cloud recovery account setup and separate recovery key, and explains that the first confirmed backup is required before cloud protection exists. Local trading remains independent. This is only navigation guidance while the protected signer, complete artifact collector, automatic schedule and blank-PC cloud restore remain pending. Customer manual/PDF/quick-start/screenshots/manifest and packaged offline guide work remain deferred by user direction; no PDF was edited.

## 27 November 2026 — Local Recovery replacement-flow wording (EV-285)

Manual impact: **required before customer release**. The existing Local Recovery guidance now matches the implemented Welcome/setup replacement route: isolated restore, separate owner key, external signed fence, final WAL position, exact till/file reconciliation, activation and reconnect. It also states that the pinned independent fencing-provider trust root is not provisioned and live/physical qualification is pending. It does not invite an operator to activate by checkbox. Customer PDF/manual/quick-start/screenshots/manifest and packaged-guide work remains deferred by user direction; no PDF was edited.

## 27 November 2026 — comp stock cost and existing General Ledger mapping (EV-284)

Manual impact: **required before customer release**. The existing local General Ledger now offers two mappings for complimentary-drink cost: the business's active expense account for COGS and active asset account for inventory. The authority refuses missing/wrong account types, stale mapping versions, incomplete movement cost evidence and duplicate journal posting. Cash & Close shows the comp cost as posted only when the exact journal reconciles; otherwise it gives the manager an unresolved gap. Operators must keep the business's account codes under their control and resolve the missing mapping before an expense is posted. No account was auto-selected and no comp was entered. The approved customer manual, quick-start, screenshots, document manifest/checksum and packaged offline guide changes remain pending by the user's explicit guide/PDF deferral; no PDF was edited.

## 27 November 2026 — offline owner-authorized till journal export (EV-282)

Manual impact: **required before customer release**. The original Modern Local Recovery panel and Legacy Admin recovery section now expose an explicitly selected offline export when the Bar service host is definitely unreachable. The operator must have the owner RecoveryKeyBundle and passphrase saved separately before a disaster, know the replacement candidate ID, enter a reason, and keep both the encrypted operations package and its separately displayed one-time package key. The owner recovery credential and passphrase are transient in the app. The export pauses and drains till commands/approvals/retries and leaves a protected hold; this till must not resume work until it reconnects to the verified replacement for the same Bar/device at a later authority epoch. The recovery package remains bound to that candidate and is not a cloud upload. No export or restore was executed. PDF/manual, quick-start, screenshot, manifest and packaged offline-guide edits remain pending by explicit user direction; no PDF was edited.

## 26 November 2026 — source integration and build (EV-280)

Manual impact: **required before customer release**. The original Cash & Close report now represents mobile-money refunds as negative-capable net tender entries and accepts a manual operator-entered statement comparison; it still does not confirm provider settlement or create a cryptographic signature. Original Payroll retries require the exact original saved details after interruption. Receipt email status shown to cashiers is limited to readiness; only Settings users with permission can view SMTP account details. Reapplying the same saved catalogue import from a second window is refused while the first attempt is resolving. Local Bar-only businesses are excluded from Legacy cloud company selection, while Restaurant/Lodge cloud paths remain eligible after classification checks. Replacement recovery status now explains that exact-operation replay is fenced in the service but the blank-PC flow has no authenticated source-till pairing; operators must preserve the source till and must not export credentials or replay by hand.

Customer manual, quick-start, screenshots, approved-document manifest/checksum and packaged offline guides remain pending at the user's explicit direction; no PDF or customer guide was edited. No customer workflow was exercised. Source builds and staged artifacts do not establish installed behavior.

## 26 November 2026 — protected till recovery and comp wording (EV-279)

Manual impact: **required before customer release**. Existing Modern and Legacy recovery controls can export an encrypted signed till-operation package; the separate recovery key is shown once and must be saved separately from that package. The original Welcome/recovery setup can import and inspect the package, but operator replay UI and independent till-history completeness are not established; operators must preserve original till data, key and journal and must not assume an imported package contains every latest operation. Exact replay and replacement activation remain fenced pending verified provider host/disk fencing, WAL continuity and device watermarks. Live replacement, recovery-key use, customer operations and physical/multi-PC qualification were not performed.

The existing Stock Pro blind-count wording now says “Comp-related shortage (not linked to a sale).” Complimentary sales are not yet separately linked to exact sale-line stock depletion; the control must not be described in customer guidance as comp-sale reconciliation. A comp accounting/tax rule and exact sale-line movement linkage remain open. Customer PDF/manual/quick-start/screenshot/manifest/packaged-guide changes remain pending by the user's explicit instruction; no PDF was edited.

## 26 November 2026 — R13, receipt email, Stock Pro, Cash & Close and recovery (EV-278)

Manual impact: **required before customer release**. The existing Data & Backup catalogue importer now keeps a protected, Bar/outlet/operator-scoped preview and exact row operation IDs so an interrupted import can be resumed without inventing new row identities. Operators must resolve an uncertain row before continuing later rows. Existing Subscription & Access exposes an owner-only signed grant import; it requires a trusted grant and remains unavailable until the service trust key is provisioned.

The original Settings page now saves local receipt SMTP configuration separately from business contact email. The SMTP password is not displayed after saving. “Configured; not tested” means settings are saved, not that the server accepted them or a receipt was delivered. Staff should not report delivery until the existing receipt result confirms it.

The existing Stock Pro blind count can include an empty/depleted lot and uses its stored conversion snapshot for whole bottles plus measured pours. A manager still reviews and approves the recorded variance; no bottle size is assumed. Cash & Close adds links from each report sale to its tender operation, drawer period and journal entries. Manually entered external card/mobile totals are comparisons only and do not prove provider settlement.

The existing Welcome replacement flow now identifies till journals, unresolved operations, external assets and old-host/storage fencing as required before promotion. It does not authorize a replacement to write while the old host may still write. Local Recovery shows cloud recovery status separately; the current state is unconfigured/unprotected and does not gate local Bar trading. Cloud enrollment and automatic encrypted backup are not implemented in this source slice.

The replacement preflight now confirms “database embedded only” only after checking supported profile fields and rejecting unrecognized external-file-like schema references. It cannot mark till work reconciled: each till must eventually provide a verifiable signed journal with a registered device key and sequence watermark, and the restored candidate needs an exact saved-operation reconciliation route.

The Modern and Legacy source builds passed, but no customer workflow was exercised. Customer PDFs, quick-start, screenshots, approved-document manifest/checksum and packaged offline guides remain pending at the user's direction; no PDF was edited.

## Integrated Bar local-first source bundle (2026-11-23, EV-277)

- Manual impact: Required. The original Sell screen now waits for a verified local database quote before showing local amounts as confirmed or sending a card-machine amount. When product prices include tax, the existing Till and receipt paths label the saved tax portion as included and use the server's saved gross snapshots. Existing Open tabs shows valid rows when one row is incomplete, but disables actions when the read or active scope is not verified. No replacement screens or new navigation were added.
- Existing Stock Pro now supports owner-entered case/bottle/measured-pour conversion, blind partial-bottle counts, exact stock movements and manager disposition in its current lot workflow. Operators must use the supplied package/pour factors and must not infer sizes. Unsupported units/prices remain blocked. Existing Cash & Close adds exact-snapshot manager approval and JSON export; it does not claim provider settlement confirmation or a cryptographic digital signature. Existing Settings now has section links; Payroll export downloads are bound to the selected calculation snapshot and escape spreadsheet formulas. Local Recovery only selects a package as matching when database name, PostgreSQL major and cluster lineage agree; a listed second copy is not rehashed, a cluster ID is not a physical-host ID, and the replacement checklist does not perform or authorize a restore.
- EV-277's Hospitality POS build passed for that source bundle. Later changes described below (migrations 0162–0166 and the receipt source edits) are not included in that build; the final affected build remains pending. No migration is applied and the installed UI has not been restarted or accepted. Do not use the new workflows on the installed Bar until the authorized migration and commissioning steps are complete.

## Stock Pro blind liquor counts and case conversions (2026-11-23)

- Manual impact: Required. The existing Stock Pro lot view records a blind physical count. When an outlet has an approved product conversion, operators enter whole bottles plus measured pours; the service converts this with that lot's immutable conversion version into the product's existing ml/l stock and recipe unit. Otherwise, counts remain in the configured stock unit. The ledger amount stays hidden until the count is submitted. A different authorized manager approves the exact variance disposition. The service writes the count, stock movement, operation identity and audit record atomically. On an uncertain result, retry the same protected operation; do not submit another count.
- An authorized inventory operator can enter actual base units per bottle, bottles per case and base units per measured pour in the existing Stock Pro area. The app assumes no package or pour size. Every conversion version requires approval from a different active manager. If initial setup applies to stock already on hand, the operator must explicitly confirm that the factors apply to those existing lots; later factor changes are refused while stock remains in active lots. Products whose existing stock/recipe base unit is not ml or l are not converted automatically and need their stock/recipe setup reconciled first.
- “Receive a case” in the existing Purchase Orders flow records whole cases, actual case cost and supplier/batch details into the existing stock balance, movement and traceable lot ledger. Migration 0162 pins the approved outlet conversion version; the service records case-to-bottle-to-base-unit-to-measured-pour lineage and exact frozen cost in one operation. It refuses conversions or case prices the local ledger cannot represent exactly; the existing base-unit receipt workflow remains available.
- Migration 0166 now orders the latest movement reconciliation by committed operation sequence, includes linked returns with their child-lot identity and blocks service-level blind counts against traceability-only manual lots. The original Stock Pro page removes a duplicate variance table and lists recent movement intervals. Frozen-cost variance is shown only when the lot's source cost is verified; expected recipe/sales use remains product-level context, not attribution to an individual lot. Waste, comp and unexplained dispositions require separate manager approval. No scale, bottle scanner or other hardware is assumed.
- Migrations 0160, 0162 and 0166, the recovery wiring and original controls are source-only pending final build, authorized service migration and installed acceptance. The 0166 integration review is still in progress. Customer PDF/manual/quick-start changes remain pending by explicit user direction; no PDF was edited.

## Cash & Close business-date report (2026-11-23)

- Manual impact: Required. The original local Cash & Close page reads an exact one-business-date, one-outlet snapshot from the local authority and can save that exact snapshot as JSON. Migrations 0154 and 0163 add an independent manager approval tied to the report content hash and correct the saved gross basis for inclusive-tax sales, including fully discounted sales. A missing historical gross snapshot is shown as unavailable; it is not replaced with net values. The approval is an auditable local manager approval, not a cryptographic signature, and JSON is not a signed PDF. Card/mobile amounts remain local tender evidence; they do not prove provider settlement.
- Migrations 0151/0154/0163 and the later source adjustment await the final integrated build, authorized service migration and installed acceptance. Customer manual/PDF/quick-start changes remain pending by explicit user direction; no PDF was edited.

## Local Settings business logo and historical receipt footer (2026-11-23)

- Manual impact: Required. The original local Settings business-profile section accepts a normalized PNG logo within its displayed size/dimension limits. It is saved in the local Bar profile and appears in the existing receipt preview, PDF and Windows receipt output; direct ESC/POS output remains text-only. Contact email does not send receipts because local receipt email is not available.
- Migration 0165 snapshots the configured footer and settings version on each newly issued sale. The original preview, Windows print and PDF output use that sale's saved snapshot, so changing Settings later does not alter future reprints. Older sales without a footer snapshot show that the original footer is unknown and omit it rather than substituting today's value. Migration 0164/0165 and the UI changes await the final build, authorized service migration and installed acceptance. Customer PDFs, quick-start, screenshots, approved-document manifest/checksums and packaged offline-guide work remain pending by explicit user direction; no customer document was edited.

## Local Daily checks and card comparison (2026-11-23)

- Manual impact: Required. The existing local Daily checks now use the verified Bar business date and outlet for reminders. The Till card total comes from the scoped local Sales report; a confirmed empty report may show zero, but an unavailable or stale report must be refreshed before comparison. This local total does not confirm the amount settled by a card provider.
- Integrated build and installed acceptance are pending. No external card settlement or customer operation was performed. Customer PDF/manual/quick-start changes remain pending by explicit user direction; no PDF was edited.

## Bar-only cloud queue and mesh admission fence (2026-11-23)

- Manual impact: Required. A Bar-only business cannot sign into the Legacy cloud POS or use its old cloud queue/peer mesh; its existing queued operations remain preserved for an approved local-authority transition and reconciliation. Eligible Restaurant/Cloud POS use continues after business admission is verified. Operators must not clear or recreate pending queue rows to bypass the message.
- The source/build does not fence older hosted Supabase writers. Server-side cutover/reconciliation, customer manual/PDF/quick-start and packaged offline-guide updates remain pending; no queue operation or customer account was changed.
- Offline Legacy restore now also pauses if the same company's saved session and scoped profile cache disagree or either identifies Bar-only operation; reconnect and verify the company before restoring cloud work. No queue row is deleted or rewritten.

## Rejected shared-drawer recount boundary (2026-11-23)

- Manual impact: Required. When an old rejected shared-drawer count has no valid original submission time, recount is refused and the period remains unchanged for owner reconciliation. Operators must not create a replacement count to bypass the warning; preserve the original drawer record.
- Migration 0146 now preserves the original count boundary across rejected recounts. If older history has no original closing-count timestamp, recount remains blocked for owner reconciliation. The affected build and migration are pending. No drawer operation was performed. Customer PDF/manual/quick-start updates remain pending by user instruction; no PDF was edited.

## Local recovery evidence and replacement-host coverage (2026-11-23)

- Manual impact: Required. The existing Local Recovery overview now distinguishes a local backup package, reachable second-copy destination, last isolated restore and last verified restore target. It also explains that a folder/WAL timestamp is not proof of a gap-free restore chain and identifies till-local journals, separately held keys, external files and old-host fencing as replacement-host concerns.
- The affected combined build and installed recovery acceptance are pending. No backup/restore was run. Customer PDF/manual/quick-start updates remain pending by the user's instruction; no PDF was edited.
- The candidate restore/import and old-writer fencing implementation is still in source development. This checklist is not an executable restore workflow and does not qualify automatic failover. Software integration/build and authorized acceptance remain pending; physical replacement-host qualification is separately deferred.

## Open tabs exact-add recovery (2026-11-23)

- Manual impact: Required for the original Sell/Open tabs recovery guidance. If an add acknowledgement is uncertain, the operator must retry the same saved tab and lines; they should not start a duplicate hold. The implementation validates the saved tab identity/version/payload and keeps the current screens and actions.
- The affected combined build and installed acceptance are pending. Customer PDF/manual/quick-start updates remain pending by the user's instruction; no PDF was edited.

## Local device-controlled Sell receipt output (2026-11-23)

- Manual impact: Required. Existing Devices settings control local receipt routing and paper width. Windows print and Save PDF now use a separate receipt document built from the verified saved sale and local business profile. Auto-print occurs only after the local service confirms the sale; a single-print guard blocks overlapping clicks. Printer errors never repeat payment; cash drawer kicks remain off until physical qualification. The first-day help now distinguishes connected software from hardware checks that still need on-site qualification.
- Migration 0148 and affected builds are pending. No receipt was physically printed or saved, no hardware was tested, and no database/app/service action was performed. Customer manual/PDF/quick-start updates remain pending by explicit user direction; no customer PDF was edited.

## Checkout-independent local Customer Display (2026-11-23)

- Manual impact: Required. The existing Customer Display now hides a stale local snapshot and shows standby until the Till sends a fresh update. Committed totals are tied to the exact server sale; live basket previews remain estimates. A presentation update failure must not prompt a cashier to repeat a sale.
- Migration 0144 is source-only pending authorized application and installation. No live customer display or sale was used for acceptance. PDF/manual/quick-start/screenshots/package guide updates remain pending per the user's instruction.

## Rabafi Settings, My Sales and display follow-up (2026-11-23)

- Manual impact: Required. Existing local Settings now explains each local setting field and distinguishes contact email from receipt delivery; verified local profile, receipt prefix and footer can appear on the existing receipt. Existing My Sales supports manager-approved full-sale cancellation and selected-quantity return, with explicit stock disposition on partial returns and post-close corrections and exact recovery. Same-shift void only restores stock. My Shift supports self attendance clock-in/out with the operator's own PIN; Till cash-up must be completed, and shared drawers require their atomic handover. Customer display and prep board distinguish confirmed idle/empty states from failed reads. The earlier inclusive-tax limitation recorded here was superseded by migrations 0155–0161, which add local quote, sale/tab snapshots, settlement, receipt and report support in source. Those migrations remain unapplied, owner-approved tax configuration and unknown legacy snapshots remain unresolved, and inclusive tax must not be enabled on the installed Bar until authorized release acceptance.
- `npm.cmd run build:hospitality-pos` passed after the partial-return and self-attendance source integration. This does not prove that the saved app/service has been upgraded or that the photographed runtime errors are fixed. No live correction, database migration, app/service restart or customer-data change was performed.
- Additional manual impact: required for the existing My Shift self-attendance controls and selected-quantity return instructions. Operators must understand personal cash-up and shared-drawer handover requirements; future customer guidance must describe inclusive/exclusive totals and clearly distinguish unverified historical tax snapshots. PDF/manual/quick-start updates remain pending by direction.
- Customer PDF/manual, quick-start, screenshot, approved-document manifest/checksum and packaged offline-guide changes remain pending by the user's instruction; no PDF was edited.

## Local self-service Staff PIN change (2026-11-22)

- Manual impact: Required. The existing My Shift page now supports a staff member changing their own local Till PIN after entering the current PIN. The local service verifies the current PIN, applies its lockout policy, stores only a salted verifier and keeps the active session while revoking the staff member's other sessions. If the current PIN is forgotten, the staff member must ask an administrator to reset it in Staff Management. On an uncertain result, retain the exact operation and retry it; do not start a second PIN change.
- Implementation is source-only pending authorized application of migration 0132 and installation/restart. Do not use this workflow until the running Bar app and service include that migration.
- Customer PDF/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide verification remain pending by user's instruction; no PDF was edited.
- Verification: source integration only; no PIN entry, saved-service migration or application restart was performed. The affected Hospitality POS build result is recorded in EV-266 after integration.

## Original Accounting Pro local setup and cash-flow classifications (2026-11-15)

- Manual impact: Required. The existing Accounting Pro setup route now reports local posting-account readiness and can add missing neutral default accounts. The original Chart of Accounts screen can edit account details subject to posted-history type protection, reactivate inactive accounts, and save versioned cash-flow classifications to the local database. The original Financial Statements screen includes classified cash-flow totals and reports unclassified journal lines; CSV export includes those totals or clearly marks classification support pending.
- Local classification and statement controls are available only when the local database reports migration 0105. The migration has not been applied to the saved Bar database. The setup page does not perform hosted activation or historical cloud cutover.
- Customer PDF/manual, quick-start, screenshots, approved manifest/checksum, and packaged offline guide remain pending and non-blocking by explicit user direction. No PDF or screenshot was edited in this slice.
- Verification: `npm.cmd run build:hospitality-pos` passed after these source changes. Tests, disposable-database validation, and saved-service acceptance remain pending by the latest instruction.

## 13 November 2026 — original Payroll route and voucher recovery

**Impact: the existing Accounting Pro Payroll page now has a local Bar workflow, and saved voucher operations have visible same-operation recovery after reload; PDF/quick-start/screenshots and packaged-guide checks remain pending by user direction and are non-blocking for this software work.** Payroll reads local finance records and accounts, creates and prepares a draft, then finalises it through a local atomic command with a separate manager approval. The page states that payroll payment and statutory filing remain external and that this workflow does not calculate statutory wages or keep personal/bank details. Voucher recovery restores the saved voucher details and exact operation ID after reload; the manager must retry that same operation, and an unavailable initial/refresh read is shown as unavailable rather than an empty list. No replacement page, PDF, quick-start, screenshot, approved-manifest checksum, or packaged-guide artifact was added or changed. Focused API and rendered-page checks, service/database checks, typechecks, and the Hospitality POS build are recorded separately in the engineering evidence. These source changes do not qualify the installed Bar service or local authority for customer trading.

## 11 November 2026 — original Finance & Close shell restored for local cash-up, sales and expenses

**Impact: Accounting Pro navigation and the available Finance & Close controls change; PDF/quick-start updates remain pending by user direction and non-blocking for this software checkpoint.** The original Finance & Close workspace now opens in local Bar mode with the existing Cash-ups & Drawers, Sales & Payments, and Expenses pages. Each uses its local Bar adapter. Unwired settlement, customer-funds, tips, daily-close and owner-review tabs are not exposed through this route. No new page was created. No PDF, quick-start, screenshot, manifest checksum or packaged-guide artifact was changed. Route tests, renderer typecheck and Hospitality POS production build pass; rendered local acceptance remains outstanding. Local-Bar commissioning remains unqualified.

## 11 November 2026 — original Purchasing desk now posts local supplier and receipt commands

**Impact: supplier, purchase-order approval and goods-receipt steps change; PDF/quick-start edits remain pending by user direction and non-blocking for this software checkpoint.** The original Purchasing desk now creates/updates local supplier records, creates a purchase order only after an exact-command manager PIN approval, and records partial or full physical receipts through the local stock ledger. Receipt lines support optional lot and expiry capture. Unknown command results keep the exact operation for same-ID retry, and the local order version guards stale receipts. Supplier email and purchase-order PDF export remain unavailable in local Bar mode. No PDF, quick-start, screenshot, manifest checksum or packaged-guide artifact was changed. Focused route/API tests, renderer typecheck and Hospitality POS production build pass; local Bar service/database rendered acceptance remains outstanding.

## 11 November 2026 — original Stock Pro recipe workflow restored to local Bar

**Impact: customer workflow and recovery guidance change; manual/quick-start PDF edits are pending by user direction and non-blocking for this software checkpoint.** The original Recipes & Costing page is restored under the existing Stock Pro route and reads coherent, scoped local menu/stock/recipe snapshots. Manager recipe writes and removals use the local atomic versioned recipe command; ambiguous outcomes keep the same operation available for retry. The page now asks for the stock quantity and unit cost used per serving. The local menu/stock/recipe snapshot must agree on its authority watermark or the page refuses edits. No PDF, quick-start, screenshot, manifest checksum or packaged-guide artifact was changed. Focused adapter/route tests and renderer typecheck pass; a build and rendered local Bar acceptance remain to be completed. Local-Bar commissioning remains unqualified.

## 5 November 2026 — restored established local Bar navigation

**Impact: customer navigation and workflow guidance change; approved PDF and quick-start edits remain pending by user direction.** The local shell now restores the established Manage label and page, original Hpos routes, Stock Pro and Accounting Pro routes, Growth Tools, and existing restaurant route aliases. Open Checks and Sales Report read through the local Bar authority. The original Accounts Payable screen now captures invoice drafts and exposes manager-approved local invoice approval and payment commands; these controls still need real local database acceptance before customer use. Split, waiter transfer, voids, exports, corrections, and other unconnected accounting workflows remain unavailable. The restored routes are not yet customer-release qualified. No PDF, screenshot, manifest checksum or packaged-guide artifact was changed. The current app was not restarted.

## 3 November 2026 — pre-login business selection and isolated workspace switch

**Impact: customer start-up and business-switch instructions change; approved guide edits remain pending by user direction.** Hospitality POS now asks the operator to choose Restaurant or a saved local Bar before credentials are entered. The choice is persisted locally. A new Bar setup reopens the same application in an isolated local profile; returning to Restaurant requires no unresolved Bar operation and ends the local session first. The owner must choose the intended business even when the same email exists in both. New setup now shows its actual business-details, install, database-verification, owner-sign-in and ready stages, and the temporary setup PIN has an explicit show/hide control. Manual/quick-start wording, chooser and setup screenshots, manifest and packaged offline-guide verification are pending and non-blocking by the user's PDF deferral. This source verification does not establish legacy setup migration, customer commissioning, or release readiness.

## 3 November 2026 — shared local Bar sign-in and session bootstrap

**Impact: customer sign-in guidance changes; approved guide updates remain pending by user direction.** A selected local Bar now presents the familiar Hospitality POS login form, authenticates owner email/password or staff ID/PIN only against the local Bar service, and builds the active business profile and feature gates from the authenticated local bootstrap response. Cloud password reset, company selection, and saved cloud-session controls are hidden in this local sign-in. Staff access recovery remains a manager action in Team. The native Menu, Stock, and Till screens are not yet integrated with local IPC; local operations still use the existing local Bar workflow panels until their service adapters and disposable rendered acceptance pass. Do not describe the normal Hpos integration as complete. Update the manual/quick-start and screenshots when the screen flow is stable; PDFs and packaged-guide checks remain pending and non-blocking under the user's instruction.

## 3 November 2026 — single local Bar chooser entry

**Impact: customer navigation and recovery wording changed; approved guide edits remain pending by user direction.** The shared business chooser now shows a completed local Bar by its saved business name with **Open Bar**, and an explicitly linked unfinished setup as one **Continue setup** card. A protected completion record or committed local authority keeps the entry Ready across app restarts and temporary service outages. Unmatched or unreadable saved attempts remain visible as a saved Bar setup for recovery. Existing Restaurant/hotel/lodge profiles and unlinked drafts are preserved; the chooser never matches or removes a draft by its display name. When an older draft has no saved association, the operator may explicitly confirm **This is the same Bar**; the chooser stores only a protected profile-ID link and keeps the draft data. Update the manual/quick-start, capture the chooser states, update the approved manifest, and verify the packaged offline guides when documentation work resumes. PDF/guide work remains pending and non-blocking for this software checkpoint per user direction; customer commissioning remains separate.

## 1 November 2026 — local setup storage guidance

**Impact: customer instructions need a future update; source PDFs remain pending by user direction.** Setup now explains the main computer versus another till, outlet naming, optional contact fields, local owner PIN, and the disk-space check. A low-space warning recommends more operating headroom; a hard installation-space shortfall blocks setup and gives an exact amount and recovery action. Recovery copies and drills show a calculated space requirement. These changes affect setup and recovery instructions, so the approved manual and quick-start must be revised after the UI is stable, then screenshots, manifest/checksums and packaged offline-guide access must be verified. Per the user’s instruction, PDF and screenshot work remains pending and is non-blocking for the software-only review; it remains required before customer commissioning.

## 29 October 2026 — offline update controls

The Modern Bar administration screen now imports a selected offline package folder into the local service inbox, lists packages, stages a selected package through the service verifier, and offers guarded apply with an operator name, reason, and exact confirmation. Imported files are copied without following links. Successful apply triggers the installed service restart; the panel surfaces a pending restart or failed-apply recovery report, and blocks further update actions until the running version is confirmed. Update apply remains unavailable when the service has disabled it. The approved customer manual, quick-start, screenshots, manifest and packaged offline guide checks remain pending at the user's direction and are non-blocking for a software release. This software change does not qualify customer updates or local-Bar commissioning.

## Current release scope — 28 October 2026

At the user's direction, pending customer PDFs, quick-start, screenshots, approved-document-manifest and packaged-guide work are non-blocking for a software release. Earlier dated entries that say an operator-guide edit is “required before release” record the manual impact and work to do when documentation resumes; this current instruction supersedes their release-block wording. This does not approve existing guides, qualify customer use, or change the local-authority commissioning NO-GO.

## 28 October 2026 — live lot balances and expiry allocation

Modern and Legacy local Bar stock panels now show current remaining lot balances alongside, and separately from, immutable receipt history. Sales use eligible in-date lots FEFO; transfers preserve lot lineage; identified returns link to their original lot, while unidentifiable returns are held in quarantine. Existing stock migrated into the ledger has unknown source-lot/expiry provenance. Customer instructions and screenshots should explain those distinctions and that some returns require inspection before they can be sold again. As directed, the manual, quick-start, PDFs, screenshots, approved manifest and packaged-guide checks remain pending and non-blocking for a software release; no guide approval or customer qualification is implied.

## 28 October 2026 — error visibility

Page-level failures in the local Bar workspace, operations panel and administration panel now use the shared error notice, which scrolls/focuses the message and presents friendly error text. Errors directly below the form that produced them remain beside the active controls so an operator can correct the form without losing PIN or field context. No command, permission, financial, stock or recovery behavior changed. Manual impact is limited to how visible error messages are presented; no PDF or quick-start edit is required for this adjustment. Customer PDFs, quick-start, screenshots and packaged offline guide verification remain pending at the user's direction.

Date: 2026-10-20.

## 26 October 2026 — Modern saved-operation SQLite migration

Manual update required before release. Commissioned Modern local Bar tills now migrate their saved-operation JSONL history into a per-device SQLite journal automatically during startup; owner setup and pairing validate storage before consuming setup/pairing actions. Original operation IDs, uncertain states and OS-protected credentials are retained. Legacy keeps its separate journal. This is saved-operation storage, not the shared financial PostgreSQL authority or a replacement for physical replicas and independent backups.

Recovery guidance must preserve the original Windows profile, protected authority profile, retained JSONL archive, SQLite journal, initialization marker and available recovery sidecars. Never replace a missing SQLite journal with an older JSONL archive or create a replacement sale for an uncertain operation. The protected profile pins the migrated backend even if both the SQLite file and marker disappear. Corruption, unavailable OS secure storage or failed durable writes block trading and require recovery; validated setup failures can be retried after the cause is repaired. Do not advise copying an active database file as a valid backup or deleting journals to re-pair around unresolved work. Test tooling uses only synthetic fixtures and does not qualify customer installation or hardware. Customer PDF, quick-start, screenshot, approved-manifest and packaged-guide changes remain explicitly deferred release gates.

## 26 October 2026 — full-sale tip cancellation follow-up

Local migration 0060 refunds an unallocated tip when cancelling the remaining sale; item returns retain the original tip. The refund uses the original tender allocation ledger and posts the signed tip reversal to Accounting. If any tip has been allocated to staff, cancellation is refused atomically with actionable reconciliation guidance; no refund, restock or approval consumption is allowed. A complete allocation/payout reconciliation workflow is still pending, so guidance must not imply that reversing a payout alone removes its allocation. Historical submitted cash-ups and old receipts are not rewritten. This customer-facing correction needs guide updates before release. Customer PDFs, quick-start, screenshots, approved-document manifest and packaged-guide checks remain deferred by the user's direction. Isolated financial checks passed; full-plan acceptance and release are not implied.

## 26 October 2026 — finance, staff, tips and paired drawer handovers

Manual update required before release. Modern and Legacy local workspaces now share structured local accounting forms for ledger accounts, supplier invoices/approval/payments/reversals, bank records/import/reconciliation, tax drafts, payroll preparation/finalisation and budgets. Select existing records to edit their current versions; incomplete record reads pause saving. Invoice estimates use exact decimal arithmetic, while the service recalculates authoritative totals. Payroll and tax drafts do not make bank payments or statutory submissions. No hosted financial ingestion is enabled.

Settings adds staff suspension/reactivation; Customers adds approved loyalty corrections; Workforce adds tip allocation, payout and reversal controls. A different active operator with the required capability approves each protected action. PIN-only approval requires a distinct PIN among eligible identities; ambiguous PINs are refused. Access is checked again when the proof is consumed. Temporary PINs remain masked. Neither a visible button nor a PIN accepted by the UI grants authority.

Drawer adds a two-operator handover: the receiving operator opens their own shift, selects another active open drawer in the outlet, counts the cash, confirms receipt and obtains the outgoing operator's own PIN approval. The database records both entries atomically, refuses insufficient outgoing cash and preserves a single stable operation on retry. No manager substitution for the outgoing operator is accepted. An uncertain result must be resolved before moving the cash again. The local cash-total correction includes original posted tenders alongside signed returns/voids; historical submitted cash-ups are not silently rewritten and require reviewed reconciliation if affected.

Customer PDFs, quick-start, screenshots, approved-document manifest and packaged offline-guide evidence remain deferred by explicit user direction. They block release, as do installed-PC tests, which the user explicitly left pending on 26 October. This assessment does not approve commissioning or automatic failover.

Migration 0059 adds a server-side safe stop for new returns/voids against closed drawers and for cash refunds exceeding the original drawer's available cash. Explain replenishment/reconciliation and the distinction between a terminal refusal and an uncertain already-sent operation. Previously committed corrections can still be looked up/replayed without another refund. This guard is not a complete closed-period reconciliation workflow. Migration 0058's decimal result serialization is internal transport enforcement; it does not change charged amounts. Isolated checks now cover actual-client fractional refunds, export integrity, closed-drawer refusal, shortage rollback and committed receipt replay. The complete plan and release gates remain open.

## 26 October 2026 — takeover recovery and complete stock lists

Manual update required before release: complete stock/lot lists, local login/readiness guidance and protected credential-journal recovery affect operator expectations. Preserve the original journal and Windows profile when secure storage cannot unlock a pending operation; do not start the transaction again with a new identity. Lot receipts remain history rather than current balances. The journal newline repair and test-runner disk preflight are internal safeguards requiring no additional operator controls. Customer PDFs, quick-start, screenshots, approved manifest and packaged-guide verification remain deferred by user direction. See the dated takeover checkpoint for actual tests and open release gates.

A partial journal write now pauses further writes on that till until storage is restored and the app restarts and recovers its original journal. If a reply checkpoint fails after sending, the UI must retain the original uncertain operation. Customer recovery instructions need this safe-stop path before release. The approval-hash guard and explicit test discovery are internal enforcement changes with no new customer controls.

## 23 October 2026 — local lot and expiry visibility

Modern and Legacy local stock panels now show outlet-scoped lot/expiry receipt history and flag expired or near-expiry receipts. The display states that received quantities are receipt history only because sales are not allocated to lots and current remaining quantity by lot is not tracked. Customer guidance must explain checking expiry dates and that this view does not replace a physical lot count. Per the user's direction, customer PDF, quick-start, screenshot, approved-manifest, packaged-guide and offline open/save edits/checks remain pending. The guarded DB test and target-device workflow are not yet verified.

## 23 October 2026 — physical drawer count

Modern and Legacy Drawer panels now let a cashier record a physical count with a note. The local service locks the open shift, captures expected cash and variance, and commits the count as an audited, idempotent drawer record without changing expected cash. The UI displays the committed count-time variance; a retry uses the same durable operation ID. Customer guidance must explain performing and recording the physical count, the variance, and the distinction between a count observation and a cash movement. Paired handover/receiver confirmation is not implemented. Per the user's direction, PDF, quick-start, screenshot, approved-manifest and packaged-guide edits/checks remain pending. No rendered or live DB click-through has been performed for this change.

## 23 October 2026 — backup schedule

The Windows server installer now registers an hourly encrypted full-backup trigger alongside the existing daily and startup triggers. This affects backup/recovery expectations. When PDF work resumes, update the Bar recovery instructions to explain that hourly local snapshots do not provide point-in-time recovery or protect against host loss, and show operators how to confirm the backup task and independent copy. Per the user's direction, PDF, quick-start, screenshot, approved-manifest and packaged-guide edits/checks remain pending. Windows Task Scheduler execution has not been qualified on a target host.

## Decision

**Manual update required before any customer release of local Bar authority.** The intended host/join/device status, connection state, opening readiness, backup/recovery and offline behavior change customer-visible setup and daily operating guidance. Those workflows are not integrated yet, so no candidate manual or quick-start update can accurately describe the finished product in this checkpoint.

## Current evidence/status

- Approved manual and quick-start: not changed; approval/checksum state remains governed by `docs/bar-manual/document-manifest.json`.
- Local-authority screenshots and rendered candidate PDFs: not produced.
- Packaged approved guides and ordinary authenticated cashier offline open/save verification: not run.
- Bar guide scripts/build/package checks: not run in this checkpoint.
- Customer-facing implementation: the committed Modern local authority now opens a cashier path for local staff sign-in, shift opening, catalogue-based cash sale and same-operation retry. Service lifecycle, pairing, setup, other Bar operations and Legacy local cashier use are not available as customer workflows; do not imply full local-first operation is ready.

## Required before release

Follow `docs/bar-manual/maintenance.md`; update the manuscript, quick-start, relevant screenshots, `coverage.csv`, `evidence.md`, `screenshots.csv`, and `qa-report.md` after UI stabilizes. Produce candidate PDFs and visually inspect them; do not mark them approved or alter the approved manifest without the established review. Verify `npm run test:bar-guides`, `npm run build:hospitality-pos`, and packaged-app offline open/save/cancel/failure behavior with an ordinary authenticated Bar user. Keep internal signing/deployment and Accounting activation details out of customer PDFs.
# Manual impact decision — 20 October 2026 continuation

Modern and Legacy Bar startup now show an authority-specific recovery boundary when a local profile is committed or its status cannot be verified. A committed local profile now opens a basic local staff login and cash counter workspace in both clients, with readiness status, shift opening, cash sale and uncertain-operation retry. These change visible startup and daily workflow guidance. The approved Bar manual and quick-start need a customer-language explanation of the message, safe next action and supported workflow, with matching screenshots, before this implementation is released. The packaged offline copies and ordinary authenticated open/save behavior must then be re-verified using `docs/bar-manual/maintenance.md` and `document-manifest.json`.

This code checkpoint is not release-ready and no customer manual PDF, quick-start, screenshot, package manifest, or offline guide was changed or claimed complete. Internal signing, deployment, Accounting activation mechanics, and unrelated product guidance remain out of scope for customer PDFs.

Per the user's 20 October 2026 direction, defer all PDF, screenshot, and manifest edits for now. Pending release work: explain the new authority boundary and recovery action in customer language; recapture the changed screen from a verified app; rebuild and visually QA both guides; reconcile/approve the manual checksum; verify packaged offline copies and ordinary-user open/save behavior.

The Modern and Legacy cashier workflows added in this continuation also affect login, opening a shift, selecting available catalogue items, reading the local readiness indicator, committing a cash sale and resolving an uncertain result. Add accurate customer instructions and screenshots after the workflow is complete. All PDF, quick-start, screenshot, manifest and packaged-guide edits/checks remain pending by the user's direction.

The capability-gated local product form adds SKU, name, category, price, tax multiplier and stock-tracking controls. Customer guidance must explain that 0.14 represents a 14% tax multiplier and that a tracked product needs stock received separately before it is sellable. PDF, quick-start, screenshot, manifest and package verification for this UI remain pending by the user's direction.

Modern and Legacy Bar local workspaces now include a capability-gated Drawer panel for recording paid-in, paid-out and float adjustments against the open shift. The panel also shows the service-calculated expected cash and timestamped movement reasons for the current shift. The UI requires a positive amount and reason; the local service enforces the actor capability, shift/outlet scope, open-shift state, idempotency and audit. Customer instructions should explain when to use each movement, how to read the history and how to resolve an uncertain result. Handover and physical drawer counts remain unconnected. PDF, quick-start, screenshot, approved-manifest and packaged-guide edits/checks remain pending by the user's direction.

Modern and Legacy Bar local workspaces now include a capability-gated Menu panel to list active products and mark each available or sold out for the current outlet. The service validates outlet scope and expected availability version, records audit/changefeed evidence, and rejects sales for unavailable products. Customer guidance must distinguish outlet availability from stock quantity and explain that the shared menu page remains on its existing cloud path until its callers are routed. PDF, quick-start, screenshot, approved-manifest and packaged-guide edits/checks remain pending by the user's direction.

Both local workspaces now support a manager-approved return covering selected quantities from multiple sale lines in one atomic command, and a separate full-sale void. The correction form explains that approval is bound to the exact action and operation; service-side capability, cumulative return limits, maker-checker, expiry and one-time-use checks remain authoritative. Customer guidance must explain selecting lines, restock/waste disposition, manager approval, safe retry after an uncertain result, and the current correction limits. PDF, quick-start, screenshot, approved-manifest and packaged-guide edits/checks remain pending by the user's direction.

Both local cash-up panels now list submitted cash-ups from the scoped local reporting window and allow a distinct manager to approve or reject a selected submission with a required reason and PIN. A reviewed cash-up can also be reopened into a new counted revision with cash/card recounts, notes, an optional supporting reference, a reason and a distinct manager PIN. The client reloads the selected shift summary; the service checks outlet scope, current state, maker-checker, period lock and one-time approval atomically, while preserving the reviewed snapshot. Customer guidance must explain the list period, review/reopen reasons and recovery from approval expiry or an uncertain result. PDF, quick-start, screenshot, approved-manifest and packaged-guide edits/checks remain pending by the user's direction.

# Manual impact decision — 21 October 2026 setup, Settings and receipts

Modern startup now offers Create this Bar / Join an existing Bar. Both local workspaces expose Settings for creating a cashier account and generating a short-lived, single-use pairing code; the receipt view can display and print a service-confirmed receipt. These are customer-facing setup, staff access, device pairing and receipt workflows. Update customer instructions and screenshots before commissioning so operators know where the server must already be running, how to protect pairing codes and how receipt printing relates to an already committed sale.

Per the user's direction, PDF, quick-start, screenshot, approved document-manifest and packaged-guide edits/checks are pending. This note is the manual-impact assessment only; it does not claim the documentation or service installation workflow is complete.

Readiness indicators now show verified ready, blocked, stale, unknown or unavailable states with the last successful check time. A stale or unavailable check pauses readiness-gated actions. The admin panels now state when the backup destination cannot be read and explain that the package list may be incomplete. Customer guidance and screenshots need to cover these messages and recovery steps. Per the user's direction, PDF, quick-start, screenshot, approved-manifest and packaged-guide edits/checks remain pending; no customer PDF was edited.

External tender entry now shows a fixed local-only status. Operators cannot select “provider confirmed”; the client refuses that status without a trusted integration, and the service also rejects it. Room charge is disabled in the local tender selector and refused with a hotel-authority explanation. Customer instructions must explain that a terminal/bank reference is a local record and does not prove provider authorisation or settlement, and that room charges require an available hotel authority. PDF, quick-start, screenshot, approved-manifest and packaged-guide work remains pending by user direction.

Legacy receipt printing now re-reads the sale through the local service in main, then passes the verified receipt fields to the existing ESC/POS adapter; Windows printer mode uses the browser print view. Modern currently provides the verified receipt print view. Neither physical printer setup nor target hardware was exercised. Document the receipt recovery/print workflow and supported printer path after PDF work resumes.

Owner Settings now allow selecting cashier, manager, stock or finance roles; non-owner staff can create only cashier identities. The local service still enforces the role delegation ceiling and prevents owner creation through this form. Customer documentation must explain the role choices and temporary-PIN handoff. PDF and screenshot work remains pending.

# Manual impact decision — 21 October 2026 discount and staff guardrails

Local sale and tab settlement now enforce a configurable discount approval threshold (default 10%) and hard maximum (default 25%) for manual and promotion discounts, with a `pos.discount` maker-checker approval required above the threshold. Staff status changes now prevent non-owner escalation against owner/manager/stock/finance identities, self-suspension and removal of the last active owner. These are service-layer controls; no Modern or Legacy discount or staff-management UI consumes them yet, so no current customer workflow changed in this checkpoint.

Before commissioning Bar local authority, the approved manual and quick-start must explain the discount approval prompt, the configured limit, the owner-only staff controls, refusal messages and the safe recovery path, with matching screenshots. All PDF, quick-start, screenshot, manifest and packaged-guide verification remains pending by the user's direction.

# Manual impact decision — 21 October 2026 modifier selections

Modern and Legacy local cash-sale and tab-addition panels now show the configured modifier groups and options for each product. Cashiers can select within the configured limits; the displayed estimate includes selected price deltas, while the local service remains authoritative for selection validation, price and tax. This changes the visible sale and tab-entry steps and the receipt's item detail. Update customer guidance and screenshots when PDF work resumes. Per the user's direction, all PDF, quick-start, screenshot, approved-manifest and packaged-guide edits/checks remain pending.

# Manual impact decision — 21 October 2026 versioned product editing

Both Modern and Legacy local menu workflows now allow users with `pos.menu_manage` to edit an active or inactive product. The form exposes SKU, name, category, price, tax multiplier, stock tracking and (while editing) active status. The menu carries the product version from a complete local query and the service rejects a stale edit with a refresh-and-review message. Customer guidance must explain that product edits affect the shared local catalogue and that a conflict requires refreshing and reviewing the current values before retrying. PDF, quick-start, screenshot, manifest and packaged-guide edits/checks remain pending by the user's direction.

# Manual impact decision — 21 October 2026 local audit search

Modern and Legacy local workspaces now expose an Audit panel to staff with `settings.manage`. It searches the current outlet's local audit history by action or recorded JSON values, shows timestamp/operation/actor, expands before/after details on demand, and pages older results. Customer guidance must explain the capability gate, outlet scope, default 30-day window, safe search and pagination. PDF, quick-start, screenshot, manifest and packaged-guide edits/checks remain pending by the user's direction.

# Manual impact decision — 21 October 2026 local stock and cash-up reports

Modern and Legacy local Reports panels now show the local service's outlet-scoped stock valuation, low-stock items, movement count and cash-up summary. Incomplete valuation (including missing cost data), incomplete cash-up records and externally unverified card settlement are labeled so reported values are not mistaken for complete or provider-confirmed totals. Customer guidance must explain report scope, the displayed periods and those completeness labels. PDF, quick-start, screenshot, manifest and packaged-guide edits/checks remain pending by the user's direction.

# Manual impact decision — 21 October 2026 local support report entry

Modern and Legacy local workspaces now expose a `settings.manage`-gated Support panel. It stores a redacted issue report, readiness blockers, severity/category and a checksum on the local Bar authority; external support delivery remains disabled and the UI asks the operator not to include secrets or guest/payment identity details. Customer guidance must make the local-only storage and disabled-delivery boundary clear. PDF, quick-start, screenshot, manifest and packaged-guide edits/checks remain pending by the user's direction.

# Manual impact decision — 21 October 2026 modifier configuration visibility

Modern and Legacy menu managers can inspect business-owned modifier groups/options and product assignments, create groups/options, edit existing definitions with version checks, deactivate definitions for new sales, and replace a product's group assignments in the local Menu panel. Customer guidance must explain how the service enforces required selection limits and option price changes, and that assignments affect all tills using the shared catalogue. PDF, quick-start, screenshot, manifest and packaged-guide edits/checks remain pending by the user's direction.


## Manual impact — local recipe editor and money values (21 October 2026)

The local menu manager now lets `pos.menu_manage` users select a sellable product, replace its ingredient recipe using business-owned catalogue items, record ingredient quantity/unit cost, or remove a recipe. The local service enforces business scope, distinct/active ingredients, positive quantities, non-duplicate components and optimistic recipe version checks; recipe changes affect stock deduction and stock valuation. Catalogue prices now arrive at the renderer as exact two-decimal strings. Customer guidance must explain these steps and the impact of recipe edits on stock/cost reports. Per the user's direction, PDF, quick-start, screenshot, approved-manifest and packaged-guide edits/checks remain pending.

## Manual impact — local promotion setup (21 October 2026)

The local menu manager lets `pos.menu_manage` users create, edit and deactivate business-wide promotion codes with percent/fixed amount, minimum subtotal, product/category/all-products scope and date limits. Modern and Legacy local cashiers now accept a code for a cash sale, show an estimate, require a different manager's PIN when the configured discount threshold is exceeded, and clearly block a promotion beyond the configured maximum. The service rechecks business date, code, eligible scope, minimum, policy, stock and exact-payload approval atomically. Customer guidance must explain the manager setup, authorised discount role, manager approval, maximum refusal and recovery after an uncertain sale. Per the user's direction, PDFs, quick-start, screenshots, manifest and packaged-guide edits/checks remain pending.

## Manual impact — local discount policy settings (21 October 2026)

Modern and Legacy local Settings now expose the service-backed discount approval threshold and maximum for users with `settings.manage`. Changing either value affects sale and tab-settlement guardrails across the business. Guidance must explain the difference between the approval threshold and the absolute maximum, that approval cannot override the maximum, and that the service applies the saved policy to every till. PDF, quick-start, screenshot, manifest and packaged-guide edits/checks remain pending by the user's direction.

## Manual impact — LAN menu catch-up and stale carts (21 October 2026)

Modern and Legacy local cashiers now refresh the shared catalogue in the background. Legacy also follows the authenticated event cursor and retention-gap response; both clients require a complete consistent snapshot after a catalogue change and clear unsent cart/promotion state when the shared menu changes. A failed refresh displays a recovery message and blocks sale commit until the menu can be verified. Customer instructions should explain the refresh notice, why an unsent cart is cleared, and how to reconnect and refresh before continuing. Per user direction, all PDF, quick-start, screenshot, approved-manifest, packaging and offline-guide edits/checks remain pending; no PDF was edited.

## Manual impact — administration and recovery panels (22 October 2026)

Modern and Legacy now expose local administration and operations including authority/database status, backup listing/creation/authenticated verification, replication status/durability and confirmed manual switchover, update status, and purchasing/customer/control/workforce/accounting workflows. Guidance must explain which capabilities are required, that backup verification authenticates encrypted bytes but does not prove a restore, that the configured Windows task and helper scripts do not prove an installed schedule or independent backup, and that manual switchover requires a reviewed recovery procedure and client repointing. Automatic failover, replacement-host restore and customer commissioning are not supported claims. Per the user's direction, PDF, quick-start, screenshot, approved-manifest, package and offline-guide edits/checks are pending; no customer PDF was edited.

## Manual impact — local customer loyalty actions (22 October 2026)

The Modern and Legacy local customer panels allow `customers.manage` staff to enroll customers, earn points against a committed local sale, and redeem points with a required reference. Modern selects from recent sales; Legacy requires the committed sale UUID. The authority checks sale/customer linkage, active program and available points; redemption is a loyalty event and is not a sale discount or tender. The Legacy panel does not approve from a cached points balance, and the Modern panel also leaves balance eligibility to the service. Customer guidance needs to explain these controls and the response to duplicate enrollment, duplicate sale earning, inactive program or insufficient points. Program setup and a current loyalty-balance read remain open. At the user's direction, customer PDFs, quick-start, screenshots, approved-manifest, package and offline-guide edits/checks are pending; no PDF was edited.

## Manual impact — export bundle retrieval contract (22 October 2026)

The Modern and Legacy Administration panels expose local export backlog, exported and acknowledged watermarks, recent batch integrity, and download actions. Staff with `export.manage` (and access to Administration) can create a bounded export checkpoint and request a download of a complete unsigned JSON bundle. The panels pause new exports if status is unavailable or a batch fails integrity reconciliation. They state that files remain local, cloud transport is disabled, and downloading does not mean upload or acknowledgement. They ask operators to confirm the file appears in Downloads because the browser does not report whether it was ultimately saved. If a request/retrieval is interrupted, the confirmed batch ID remains available for another read of the same bundle; operators should not create a replacement export to recover the download. The service scopes and verifies status by business/outlet/authority epoch and checks batch manifest and event hashes.

**Customer PDF, quick-start, screenshot, approved-manifest and packaged-guide work is pending at the user's direction.** No customer guide or PDF was edited in this continuation. Before customer release, document the capability requirement, create/save/retry steps, unsigned/local-only status and the distinction between export and acknowledgement; then complete the approved guide and offline package workflow.

# Manual impact decision — 22 October 2026 loyalty programme query

Migration 0043 adds an authenticated, outlet-scoped local service query for programme configuration, but no Modern or Legacy operator screen consumes it yet. The customer-facing workflow has not changed in this source checkpoint. When programme management UI is added, explain earn/redeem settings and outlet versus business scope in the approved guide. Per the user's direction, customer PDF edits remain pending; no PDF was changed.

# Manual impact decision — 22 October 2026 loyalty programme administration UI

Modern and Legacy owner administration now display the current business-wide and outlet-specific loyalty programmes and can create or version-update the selected programme through the local service. The UI states when business-wide changes affect all outlets, refuses a new business-wide programme when one is already configured, validates the minimum redemption as a whole number, and pauses saves when the authoritative list is unavailable. The service remains responsible for capability, scope, uniqueness, version conflict and audit enforcement.

This changes customer-facing Bar administration guidance. When PDF work resumes, update the approved manual and quick-start with programme scope, earn/redeem settings, active status, concurrent-edit recovery and the fact that changing rates does not change existing point balances. Per the user's direction, PDF, quick-start, screenshot, approved-manifest and packaged-guide changes/checks remain pending; no PDF was edited.

The owner editor also supports creating an outlet-specific programme. It takes the outlet ID exclusively from the scoped service query and disables creation where an outlet programme already exists. This makes customer-facing instructions need to distinguish the business-wide and outlet-only setup choices. PDF/quick-start/screenshots/manifest/package checks remain pending by user direction.

The loyalty workflow now includes a timestamped `loyalty.account.get` read in both customer operations panels. It is sourced from the local ledger for a customer in the authenticated business/outlet. The balance is informational: the server rechecks programme status and points during earn/redeem commits. Customer guidance must explain the checked time and that a displayed balance does not guarantee redemption. Per the user's direction, PDF, quick-start, screenshot, approved-manifest and packaged-guide work remains pending.

The latest loyalty balance read addition is customer-facing and expands required manual guidance: selecting a customer, the timestamped local points balance, refresh behavior after loyalty actions, and the rule that redemption eligibility is rechecked when committed. No guide or PDF was edited; all PDF, quick-start, screenshot, approved-manifest and packaged-guide work remains pending at the user's direction.

Export UI displays a batch event count that can exceed the configured group limit when one atomic command emits multiple outbox events. Bundle creation and recovery actions are unchanged. Customer guidance should describe the file's returned event count rather than infer a fixed event-row cap. PDF/quick-start/screenshot/approved-manifest/package edits remain pending by user direction.

# Manual impact decision — 27 October 2026

Takeover follow-up: first-run choice now precedes cloud startup. Choosing restaurant/cloud restarts the app, and the choice is remembered. Local setup retains committed-authority priority. The setup/restart guidance needs customer documentation before release; PDF, screenshot, quick-start and manifest edits remain deferred by the user.

Cashier/correction follow-up: Modern and Legacy show plain local-server status and recovery guidance, hide technical blocker codes from ordinary cashiers, and preserve manager diagnostics. Connection failures retain same-operation recovery instructions; uncertain outcomes and financial refusals remain visible. Correction detail now exposes authoritative remaining quantities, supports a subsequent partial line return, and labels cancellation as remaining sale/tip rather than refunding the entire original sale again. A manager-approved cancellation can refund an unallocated tip after all items were returned, while allocated tips, closed original drawers and shortages remain blocked. Customer guides must cover these changes before release; their artifacts remain deferred. Database and final application verification are recorded separately in the takeover checkpoint; a visible control is not readiness evidence.

Modern setup recovery guidance and Modern/Legacy return and void readiness messaging affect operator workflows. Customer guidance must explain retrying local authority status or signing in after committed setup, and retaining the correction while checking local readiness. The customer PDF, quick-start, screenshots, approved manifest and packaged offline guide checks remain deferred at the user's direction and are release gates. The export canonicalization guard has no separate customer-facing impact.

The temporary export epoch equality check was removed; earlier event epochs must remain exportable after recovery. This investigation has no separate manual impact.

# Manual impact decision - 27 October 2026 cloud synchronisation panel

Manual update required before release (administrator/owner-facing only). Modern and Legacy Bar administration now include a **Cloud synchronisation** section. It reads the local service's durable upload state (transport mode, configured/enabled, signing secret present or missing, schedule, pending events, prepared/failed batches, acknowledged watermark, last check/success/failure, next due, cash-up final-sync result and the latest batch) and offers "Sync now", an enable checkbox, receiver URL, signing key identifier, 15-minute or daily schedule, daily time and a batch limit.

Customer-facing guidance rules for the approved manual and quick-start:

- Local PostgreSQL remains the financial authority. Enabling or failing an upload never changes local sales, cash-up, stock or reports, and the cashier does not wait for an upload.
- Only the designated Bar server uploads; a till configured as a client reports that it is not the uploader. A client cannot acknowledge a batch from the till UI.
- "Accepted" means a receiver reported `ingested`. A received or validated receipt, a saved export file, a green status or an enabled toggle is not acceptance. Pending work stays on the Bar server and retries.
- A missing signing secret, a missing receiver or signing key identifier, an unreachable receiver, a timeout, a refused signature or a manifest mismatch must be shown as a retained failure with a safe retry path; never advise deleting batches, editing local totals or re-running a sale to clear the queue.
- The receiver URL may contain credentials; the UI shows a redacted value and accepts a new value only when the operator re-enters it. Guides must not instruct operators to paste a stored credential back into the form.
- Hosted cloud activation is **not available** in this release. Customer documents must not promise Supabase ingestion, hosted reports containing un-ingested trade, or a hosted activation procedure. The `local_test` transport is limited to a loopback test receiver on the same machine and is a development/verification tool, not a customer feature; the `approved` transport is reserved and refuses to run until separately authorised.
- 15-minute and daily scheduling, "Sync now" and the automatic final pass after a committed cash-up are workflow guidance that must match the shipped controls.

The export panel copy was also corrected: saving a JSON bundle is a local file, not an upload and not an acknowledgement.

No cashier screen, sale, payment, stock or cash-up workflow changed in this step. Customer PDF, quick-start, screenshots, approved-document manifest and packaged offline-guide evidence remain deferred at the user's direction and remain release gates. No hosted Supabase migration, receiver deployment, ingestion, cutover, release, commit or push was performed.
Operator-visible detail added after review: when the Bar server configuration has the transport disabled, the panel states that upload is disabled and the "Sync now" button is unavailable, so a cashier or manager cannot start a pass that would only record a disabled result. Enabling local configuration alone does not authorise a hosted upload; the transport remains an installation-level decision.

# Manual impact decision — 27 October 2026 catalogue snapshot and sync progress labels

Modern and Legacy catalogue refresh now validates that product and availability pages share the same authority scope and snapshot watermark, and that each product identity, SKU and version matches one-to-one. If the snapshots drift or pagination is invalid, the client retries within a bound, clears stale menu/edit state and blocks affected edits or sales until a complete snapshot is loaded. Admin export and cloud panels label counters as highest observed sequence values and explain that gaps or pending work can remain; a high acknowledged sequence does not prove a contiguous checkpoint or complete ingestion. Customer guidance should describe those pause-and-refresh and progress meanings. The approved manual, quick-start, screenshots, manifest and packaged offline-guide checks remain pending at the user's direction; no PDF was edited.

# Manual impact decision - 27 October 2026 witness failover

**Superseded status correction (27 October 2026):** The witness workflow described below is experimental and is not available in the production local Bar service. Startup refuses `failover.mode = witness` before opening the database or listening because transaction fencing and promotion safety are unproven. Do not publish the witness setup, promotion or recovery instructions below as an available customer workflow. The approved customer manual and quick-start remain deferred by the user; when that work resumes, document only the supported fail-closed behavior until a separately qualified coordinator is approved. The engineering record and exact failure analysis are in `FAILOVER_2026-10-27.md`.

The following is a historical draft of guidance for the unqualified witness prototype. It must not be treated as a description of a supported customer workflow or copied into customer documents. Any future manual update must be based on a qualified supported topology; until then, describe only that trading remains stopped when safe authority cannot be established.

Customer-facing guidance rules for the approved manual and quick-start:

- **A stopped screen is not a lost sale.** If trading stops because failover verification could not complete, the till must keep the original operation and the cashier must not start a replacement sale. The plain message says trading is stopped and to call the owner; technical blocker codes and lease details stay in administration.
- **Never unfence a host.** There is no unfence or resume control, and restarting the old primary will not make it writable again. Guides must not tell an operator to clear a fence, edit a flag, delete files or re-run setup to get the old server trading.
- **Repointing tills is manual in this release.** Automatic client repointing and service discovery are not implemented. After a promotion, every till must be pointed at the stable authority address (or the address the owner configured as the authority URL) before it can trade. Guides must not promise that tills move by themselves.
- **Re-enrol the old primary as a standby** from the promoted primary using the existing standby enrolment procedure before expecting synchronous durability again. Until then the promoted host runs with single-host durability, and it may keep the gate closed if synchronous settings remain configured with no caught-up standby; that is a safe stop, not a fault to work around.
- **The witness is an availability dependency.** If the witness machine or its state file is unavailable, trading stops and no standby promotes. Do not run two witnesses for one cluster, do not regenerate a lost witness state to force a new epoch, and do not restore an older witness state copy.
- **Only the designated server promotes.** A till never becomes an authority and a visible failover status or fence button is not permission. The administration action is loopback-only, capability-checked and audited.
- **Honest status words.** "Verified" automatic failover means live witness lease evidence exists for this host at its authority epoch. Reaching the witness, a configured URL or a green build does not. Administration must show the gate state, lease holder and remaining time, reported durability and the last decision rather than implying availability.
- **No hosted or customer-ready claim.** This release does not authorise a customer Bar cutover, an installer for a witness machine, automatic client repointing, or hosted activation.

Source includes a refused-trading message (503 `AUTHORITY_FENCED`) and readiness blocker for the disabled witness path; these do not make witness failover available. Customer PDF, quick-start, screenshots, approved-document manifest and packaged offline-guide evidence remain deferred at the user's direction and remain release gates. Physical multi-PC failover, power-loss and Windows 7 qualification are also deferred. No hosted Supabase change, deployment, cutover, release, commit or push was performed.

## Manual impact — synthetic transition export verifier (28 October 2026)

The new version-1 verifier is a developer-only command for synthetic source fixtures. It writes a dry-run receipt and never contacts a database or imports customer records. It adds no Bar operator screen, permission, daily workflow or customer-visible behavior; no customer manual update is required for this internal tool. Its output is explicitly not an import or cutover approval. Customer PDFs, quick-start, screenshots, approved-document manifest and packaged-guide work remain pending at the user's direction.

## Manual impact — resumable local setup and Legacy pairing (28 October 2026)

Modern Bar setup now displays a **Resume saved setup/pairing** action when a protected provisioning request is pending after an interrupted or ambiguous response. Legacy POS displays **Resume saved pairing** under the same condition, and suppresses a new-code form until the saved attempt is resumed or repaired. Status exposes only the pending kind and recoverability; staged credentials and pairing details remain in protected main-process storage. The owner may need to close and reopen the app after the local authority is committed. Customer guidance must explain resuming the original attempt, not requesting a new code or clearing local files, and escalating an unreadable recovery record. This changes first-run/recovery guidance. Customer PDF, quick-start, screenshots, approved-manifest, packaging and offline-guide edits/checks remain pending by the user's direction; no customer guide was edited.

## Manual impact — synthetic transition export validation hardening (28 October 2026)

No customer-facing workflow changed. The developer-only offline validator now refuses duplicate outlet declarations, missing business/outlet inventory, invalid or timezone-free export timestamps, and unresolved pending operations without a resolution receipt. **No customer manual update is required for this internal-only validation change.** Customer data must not be submitted to this prototype, and customer PDF work remains deferred.

## Manual impact — completed provisioning-stage reconciliation (28 October 2026)

No customer-visible workflow or control changed. At startup, Modern and Legacy now clear a leftover encrypted staging record only when its staged device credential exactly matches the credential in the committed authority profile; a different staged credential is preserved. This is internal recovery cleanup with no new operator instruction. **No customer manual update is required for this internal-only change.** PDF work remains deferred.

## Manual impact — declared transition relationship validation (28 October 2026)

No customer-facing workflow changed. The internal synthetic transition validator now checks explicitly declared source relationships for a unique target, nullability, and declared business/outlet scope, and includes linked/null row counts in its receipt. **No customer manual update is required for this developer-only validation change.** Customer PDFs, quick-start, screenshots, approved-document manifest and packaged offline-guide checks remain pending at the user's direction.

## Manual impact — required transition row scope (28 October 2026)

No Bar operator flow changed. The developer-only synthetic transition validator now rejects records without a business owner and requires outlet IDs for its listed outlet-owned operational collections. **No customer manual update is required for this internal validator change.** Customer documentation and approved PDF work remain pending at the user's direction.

## Manual impact — Modern local network diagnostics (28 October 2026)

The Local authority administration panel now displays the configured endpoint scope, service liveness/readiness, database reachability, TLS expiry, write-authority basis and automatic-failover evidence. This is read-only and adds no network, promotion, or membership control. It changes troubleshooting information shown to a Bar administrator; customer guidance may need a corresponding explanation of these states before release. Per the user's direction, PDF/quick-start/screenshots and approved-manifest changes remain pending. The UI states that reachability is not trading readiness and does not authorize failover.

## Manual impact — declared financial reconciliation in transition validator (28 October 2026)

No operator workflow or customer-facing behavior changed. The developer-only synthetic export validator can now compare a parent money field against exact child-row sums for explicitly declared business/outlet-scoped relationships. No customer manual update is required for this internal validation feature. It is not an importer or cutover approval; customer PDFs and related artifacts remain pending by user direction.

## Manual impact — selected-lot waste and quarantine inspection/release (28 October 2026)

Modern and Legacy local Bar stock panels now require the manager to select the precise lot for approved waste and provide inspection evidence before releasing quarantined returned stock. These actions change visible stock workflows and need customer instructions/screenshots before customer rollout. Per the user's direction, the manual, quick-start, PDFs, screenshots, approved manifest and packaged-guide checks remain pending and non-blocking for a software release. No customer guide was edited or approved; local Bar commissioning remains NO-GO.

## Manual impact — local journal posting and accounting period close (29 October 2026)

The local finance workspace now exposes a date-filtered trial balance, journal posting and maker-checker period close forms. The journal form helps catch unbalanced entries before submission; the local service remains authoritative. Period close requires a separate approver and prevents new postings to a closed period. These visible accounting workflows require customer instructions before rollout. Per the user's direction, all customer guide artifacts remain pending and non-blocking for a software release; no PDF was edited or approved.

## Manual impact — fresh Bar local setup default and support report history (29 October 2026)

A fresh `hospitality-pos` install now opens the local owner setup path by default; choosing an existing cloud workspace remains an explicit action. This does not create an authority or permit trading until local setup and service readiness succeed. The local support panel also shows paged, outlet-scoped report history to settings managers. Both changes affect visible setup/support workflows. Customer guidance remains pending and non-blocking for a software release by the user's direction; no PDF or approved guide was changed.

## Manual impact — closed-shift tip payout correction (29 October 2026)

When reversing a paid tip payout after its drawer has closed, the manager must select a different open manager drawer. The service records a compensating paid-in movement in that drawer, links it to the original payout, and leaves the original cash-up unchanged. This is a visible recovery instruction and requires customer guide updates before rollout. Per the user's direction, PDFs, quick-start, screenshots, approved manifest and packaged-guide checks remain pending and non-blocking for a software release; no guide was edited.

## Manual impact — Legacy local network diagnostics (28 October 2026)

Legacy local-authority administration now shows the endpoint scope, service reachability/liveness/readiness, database reachability, TLS state, write-authority basis and automatic-failover evidence. This is read-only and adds no network, promotion or membership control. Bar administrator troubleshooting guidance should explain these states before release. Customer PDF, quick-start, screenshots, approved-manifest and packaged-guide work remain pending by the user's direction; no customer guide was edited.

## Manual impact — secondary encrypted backup copy status (29 October 2026)

When `BAR_LOCAL_BACKUP_COPY_TO` is configured, manual backups now write the same encrypted package and manifest to that destination, and Modern/Legacy administration shows whether the destination is readable. The Windows installer refuses a copy path that overlaps the live PostgreSQL directory, primary backup directory, service data or installation. This is a visible owner recovery control; customer instructions should explain reconnecting the destination and that a second folder on the same physical drive is not an independent backup. The change still does not add WAL/PITR or prove off-host recovery. Per the user's direction, PDFs, quick-start, screenshots, approved manifest and packaged-guide checks remain pending and non-blocking for a software release; no guide was edited or approved.

## User-directed pending classification — 28 October 2026

The user directed that the remaining PDF, quick-start, screenshot, approved-document-manifest and packaged offline-guide work be skipped for now and recorded as pending, not blocking a software release. The same pending/non-blocking classification applies to the broader guide-dependent Bar suite, installed-PC/hardware checks, source-specific Lounge transition and remaining extended qualification work. This is a release-scope classification only: it does not represent guide approval, customer acceptance, a successful broad suite, a Lounge import, or local-authority commissioning. The local authority remains unqualified/NO-GO for commissioning until its separately stated operational and data-integrity gates pass.

## Manual impact — test harness and verification corrections (29 October 2026)

No customer workflow or UI behavior changed in this follow-up. A test-only environment flag was added to the isolated PostgreSQL runner, and stale regression snapshots were updated for already-implemented local routes. No customer manual update is required for these internal verification changes. All deferred customer guide and packaging work remains pending by user direction.

## Manual impact — new Bar and till connection wording (30 October 2026)

Setup now uses the labels “Set up a new Bar on this computer” and “Connect this till to my Bar” and explains that the main computer stores the Bar records. The one-use till code and certificate fingerprint are shown as connection details. This changes first-run/setup and pairing guidance, so the customer manual and quick-start need a later update and an installed workflow review. Per the user's direction, PDFs, screenshots, approved-manifest/checksums and packaged offline-guide checks remain pending and non-blocking for a software release. No PDF was edited or approved. This UI wording does not establish that LAN TLS, server installation, multi-PC pairing or customer commissioning is qualified.
## 2 November 2026 — installation progress and secure LAN pairing

Binding follow-up: continue the same saved attempt, without another registration. Primary errors show the actual installer failure; raw PowerShell diagnostics remain in Support details. Typed parameters, runtime-path and temporary initialization/validation permission corrections add no customer controls. Manual impact: include this recovery/error guidance in the already pending installation section. PDFs/quick-start/screenshots/approved-manifest/packaged-guide work remain deferred and non-blocking by user direction; no PDF changed.

Follow-up: the shared profile chooser now offers **Open saved local Bar setup**. It opens the dedicated Bar window without creating/selecting another company and preserves the saved attempt/prefill. A failed or incomplete saved-status check blocks new registration and provides a retry-status action. The Windows installer uses one administrator permission prompt via the Windows command host; the cashier app remains non-elevated. Customer PDF/quick-start/screenshots/packaged-guide updates remain deferred and non-blocking by user direction. The real harmless elevation smoke passed; applying the fix to the already-running app and completing its saved installation remain pending.

Manual impact: setup displays actual stages, elapsed time, last activity and migration counts; an activity warning explains preserving the same attempt. Administrator-launch failures give concise guidance and collapsed support diagnostics. Pairing displays private HTTPS addresses plus the certificate fingerprint to compare on the connecting till. The main database remains private to the server. Customer manual/quick-start, screenshots, approved checksum manifest and packaged offline guide checks remain pending and non-blocking for this source checkpoint by user direction. No PDF was changed. Installed elevation and physical LAN qualification remain unverified; do not describe this checkpoint as a commissioned customer setup.

# 1 November 2026 — offline owner email/password

Manual impact: owner setup now collects an email address and password for offline sign-in; owner PIN remains for in-person approvals. Both Modern and Legacy sign-in screens provide owner email/password and staff ID/PIN modes. Existing commissioned owners without a password credential and isolated practice accounts retain PIN compatibility. Password reset requires the main computer's protected setup credential and signs out other sessions. Customer PDFs and quick-start, screenshots, approved document manifest/checksums, and packaged offline guide Open/Save verification are pending by user direction and do not block this software checkpoint. Customer commissioning evidence remains separate and unqualified.

Replacement-server reconnection now accepts owner email/password after the authenticated-device endpoint challenge, with an explicit original staff-ID/PIN option for existing accounts. Both workspaces use the same shared proof and screen, retain saved operations, and revoke the temporary verification session.

The installer diagnostic reader now strips NUL bytes before redacting secret-like values, covering PowerShell UTF-16 logs decoded as UTF-8. This internal error-handling change has no customer-visible workflow effect, so no separate manual update is required. Installation recovery guidance remains pending with the already deferred manual/quick-start update described above.

The saved-attempt recovery path now resumes a protected PostgreSQL cluster after an interrupted install and avoids running `initdb` over it. The Windows service startup also now reads its configured launch options correctly. The customer-facing prompt still requires the owner to enter their PIN and choose a password. Manual impact is required for this setup/recovery behavior; update the manual and quick-start during the already deferred guide pass, with screenshots, approved checksums and packaged offline-guide checks. No PDF was edited, and these guide tasks remain pending and non-blocking for this software release by user direction.
## First-use follow-up (2026-11-02)

- Bar manual impact: Required. First-run sign-in guidance, empty-menu messaging, product tax entry and opening-stock sequence changed.
- Customer manuscript and quick-start: Updated with the owner sign-in after restart and first product / opening stock steps.
- Screenshots and PDFs: Pending by user direction. Re-capture the normal workspace flow, rebuild both approved PDFs, inspect pagination, and update evidence/manifest before release.
- Verification performed: Local Bar Electron/browser and isolated synthetic service checks passed as recorded in EV-180; manual visual verification remains pending until approved screenshots/PDFs resume.

## Normal Hpos route shell and Manager PWA Bar boundary (2026-11-02)

- Bar manual impact: Required. The normal Hospitality POS navigation now opens local Bar Sell, Menu, Stock, Tabs, Cash/cash-up, Returns, Reports, workforce, expense, customer, control, admin and settings panels under the local authority profile. Some routes without a local implementation now show an explicit unavailable message. The later manual update must explain the local mode, capability-dependent visibility, and where unsupported work is completed.
- Manager PWA impact: Bar labels/freshness were corrected and old hosted Bar POS/stock pages are withheld until a verified local projection is available. The online owner projection, charts and last-successful-sync UI are not complete and must not be described as active.
- PDFs, quick-starts, screenshots, approved-manifest/checksum and packaged offline-guide verification: Pending by user direction and non-blocking for a software release. No customer PDF or approved document was changed in this work.
- Verification performed: EV-181. The current running Rabafi app/database and customer records were not touched or restarted.

## Manager PWA Bar notifications follow-up (2026-11-02)

- Bar manual impact: Required. The Manager PWA notification drawer now explicitly says Bar sync alerts are not connected and does not show the older accommodation/runtime notifications as Bar alerts. The support preference uses Bar Support wording. A later guide update should explain that owner sync alerts appear only after verified sync is enabled.
- PDFs, quick-starts, screenshots, approved-manifest/checksum and packaged offline-guide verification: Pending by user direction and non-blocking for a software release. No customer guide was changed.
- Verification performed: Focused PWA projection and membership tests passed 22/22; Manager PWA production build passed. See EV-182.

# 2026-11-02 owner projection checkpoint

The new Command Central owner-link form is available only for a loopback `local_test` receiver. It is not enabled in customer/hosted profiles and does not authorize or change local trading. No approved customer PDF update is required for this test-only control. The user directed PDF, quick-start, screenshot, manifest and packaged-guide changes to remain pending and non-blocking; reassess before any customer activation.

## Normal Hpos local Menu route (2026-11-04)

- Manual impact: Required. The regular Menu navigation now opens a local-authority page for product create/edit, outlet availability and archive. It uses version checks, preserves history through archive, and blocks additional edits until an unknown operation is retried under its original ID. Stock and Till still use their local Bar workspace panels.
- Customer PDF, quick-start, screenshot, approved-manifest/checksum and packaged offline-guide work: Pending by the user's instruction; recorded as non-blocking for this software checkpoint. No PDF was edited.
- Verification: route/authority tests passed 8/8; renderer typecheck and Hospitality POS production build passed. Two disposable PostgreSQL catalogue/availability tests passed, and a rendered Chromium Menu flow passed 1/1 against real PostgreSQL query/command contracts. The test uses a renderer bridge, so Electron IPC/service transport acceptance remains pending before commissioning.

## Local Bar owner first-use sign-in notice (2026-11-04)

- Manual impact: Required. After Bar setup, the shared login shows the saved owner email/password instruction; it clears only after owner sign-in succeeds. Staff PIN entry does not consume the owner notice. A notice-storage error does not block successful local sign-in.
- Customer PDFs, quick-start, screenshots, approved-manifest/checksum and packaged offline-guide changes: Pending by user's instruction and non-blocking for this software checkpoint. No PDF was edited.
- Verification: focused first-use/local-route checks passed 6/6 and `npm.cmd run test:bar-local-electron` passed 109/109. Rendered authenticated owner-login acceptance remains pending.

## A08 committed-sale catalogue-change regression (2026-11-04)

- Manual impact: None for this change. It adds database regression coverage and updates internal acceptance evidence; it does not change operator-visible behavior.
- Customer PDFs and approved guide/package work: Pending by user's instruction and non-blocking. No PDF was edited.
- Verification: EV-194, isolated PostgreSQL sale replay passed 1/1.

## Interrupted client submission recovery (2026-11-04)

- Manual impact: None. The Modern SQLite/JSONL and Legacy JSONL journals now record an interrupted send as outcome-unknown/uncertain after restart while retaining its original operation and retry path. No operator-visible workflow or guidance changed.
- Customer PDF, quick-start, screenshot, approved-manifest/checksum and packaged offline-guide work: Pending by the user's instruction and non-blocking for this software checkpoint. No PDF was edited.
- Verification: Modern journal regressions passed 9/9 and the full Legacy test command passed 54/54. The DB/API post-commit process-kill case passed in the prior guarded isolated run; its standalone rerun in this execution was blocked by the missing explicit isolated-test cluster configuration (no database connection was made). See EV-199.

## Isolated practice Bar audit (2026-11-04)

- Manual impact: Required before customer use. The app exposes a separate practice window with a persistent TRAINING banner, separate owner PIN and practice-only reset. Customer guidance must explain the separation from live Bars, practice-only receipts/data, safe reset and return to the live window.
- Customer PDFs, quick-start, screenshots, approved-manifest/checksum and packaged offline-guide work: Pending by the user's instruction and non-blocking for this software checkpoint. No PDF was edited.
- Verification: Isolation/reset unit tests passed 3/3; the real practice-cluster integration test was skipped because it is opt-in and the required 4 GiB free-space reserve is unavailable. See EV-201.



## Owner projection read surface (2026-11-03)

- Bar manual impact: Required before customer activation. The uncommissioned Manager PWA owner view can show sales, stock movement history and submitted cash-up records after a verified owner link is approved. It explicitly does not show live stock-on-hand or card settlement and must not be used as the trading authority.
- Customer guides: No customer manual change is required for this test-only, non-deployed receiver in the current software checkpoint. Before enabling it for customers, update the manual and quick-start with owner linking, freshness, movement-history versus stock-balance distinctions, cash-up scope and safe recovery guidance.
- PDFs, screenshots, approved-manifest/checksum and packaged offline-guide verification: Pending by user direction and non-blocking for the software changes.
- Verification performed: EV-184. No hosted receiver, mail provider, Supabase deployment or customer Bar was used.

## Original Manage PIN and cash-up recovery (2026-11-05)

- Manual impact: Required. The familiar Manage sign-in now accepts the full supported 4–12 digit local manager PIN. Cash Close shows pending local cash-up reviews and recovery status. My Cash-up records a counted cash amount and atomically hands over the current shift; the displayed guidance explains that the amount is entered by the cashier and expected cash/variance are server-derived. An unresolved result must be recovered using its original operation; staff must not create a second handover or review decision. Shared-drawer close, cash-up proof upload and PDF/export are not available in local mode yet.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide verification: Pending by user's instruction and non-blocking for this software checkpoint. No PDF was edited.
- Verification: EV-206. Rendered smoke checks and disposable PostgreSQL/API tests passed. Installed-app acceptance and owner sign-in remain pending; do not infer that this source fix is loaded into the saved installation.

## My Shift local authority and cash projection (2026-11-05)

- Manual impact: Required. The established My Shift page shows the signed-in staff member's shift from the local database and opens the Till shift using a local database command. It keeps cash-up submission status visible while withholding expected and counted reconciliation totals. Local self-service PIN change is now available in source through the protected local command; its migration/installed acceptance and manual update remain pending. Staff attendance clock-out is still unavailable from this page until that specific workflow is implemented.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide verification: Pending by user's instruction and non-blocking for this software checkpoint. No PDF was edited.
- Verification: EV-207. Source adapter, route, typecheck and builds passed. Migration 0087's PostgreSQL behavior is unverified because the guarded test runner refused to start below its 4 GiB disk reserve. Installed-app acceptance remains pending.

## Shared shift close in local mode (2026-11-05)

- Manual impact: Required. Shared shift close, attendance clock-in/out and shared drawer close are not yet available for locally operated Bars. The original screen explains that it sent no request and points staff to My Shift/My Cash-up for the local personal Till shift flow. Operators should not use the hosted attendance/drawer flow from a local Bar.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide verification: Pending by user's instruction and non-blocking for this software checkpoint. No PDF was edited.
- Verification: EV-209. Source boundary, typecheck, local Bar tests and builds passed. Local attendance/shared drawer contracts remain outstanding.

## Local Team board reads (2026-11-05)

- Manual impact: Required. The existing Team board now shows active staff and attendance from the local Bar database. In local mode the board is read-only: clock-in, clock-out and handover note actions are disabled until a local staff PIN workflow is available. Do not use a hosted attendance action for this Bar; follow the site's approved manual attendance process until the local screen supports it.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide verification: Pending by user's instruction and non-blocking for this software checkpoint. No PDF was edited.
- Verification: EV-211. Rendered original-page acceptance, local adapter/route checks, renderer typecheck and Hospitality POS build passed. Installed-app acceptance remains pending.

## My Sales local receipt history (2026-11-05)

- Manual impact: Required. The existing My Sales page displays the signed-in cashier's complete local receipt history and recorded receipt detail. It does not expose hosted sale correction or void actions in local mode; those actions remain unavailable until the local atomic correction workflow is complete. The operator should use receipt detail/print for supported historical lookup and must not retry a correction through a cloud path.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide verification: Pending by user's instruction and non-blocking; no PDF was edited.
- Verification: EV-214. Adapter/contract/route checks, rendered original-page smoke, renderer typecheck, Hospitality POS build and Modern/Legacy regression suites passed. PostgreSQL execution of migration 0088 remains pending below the guarded disk reserve; installed-app acceptance remains pending.

## Expenses and Customer creation in local Bar (2026-11-05)

- Manual impact: Required. The existing Expenses page can record a dated expense only after an operator with accounting manage access selects an active expense account and a distinct active payment account. The local authority posts both journal lines atomically and blocks closed periods. Reversing a posted expense requires a reason and approval by a different authorised manager using their PIN; the authority checks the loaded version and posts a balanced compensating journal entry. Expense exports and payment processing are unavailable in this page. The existing Customers page can create a name and optional phone/email record. Notes, marketing permission, customer edits, credit changes, loyalty and visit/spend history are unavailable in local mode. Operators must not repeat an unresolved submission; use its saved-operation retry.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide verification: Pending by user's instruction and non-blocking; no PDF was edited.
- Verification: EV-215. Original Expenses and Customers rendered smokes, focused route/operation tests, Modern/Legacy regressions, renderer typecheck and production build passed. PostgreSQL execution remains pending below the guarded disk reserve; installed-app acceptance remains pending.

## Approved local expense reversal (2026-11-05)

- Manual impact: Required. A posted expense can now be reversed from the original Expenses page. Enter the reason and ask a different authorised manager to enter their PIN. The local authority validates the loaded version, consumes a one-time approval and posts a balanced compensating entry; the original remains in the ledger. If the result is uncertain, use the saved reversal retry and do not submit a second reversal.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide verification: Pending by user's instruction and non-blocking; no PDF was edited.
- Verification: EV-216. The original Expenses rendered smoke exercised post and approved reversal; focused operation tests, full Modern Bar regression, renderer typecheck and Hospitality POS build passed. PostgreSQL and installed-app acceptance remain pending.

## Empty event-feed compatibility (2026-11-05)

- Manual impact: No manual update required. The service now interprets a null `max(commit_sequence)` as zero only when the local event feed is empty. This preserves the existing customer-visible event behavior while allowing older local schemas to return a valid empty feed.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide verification: Pending by user's instruction and non-blocking; no PDF was edited.
- Verification: EV-219. Validator/route tests, Modern and Legacy suites, staged local-service verification, renderer typecheck and production build passed. PostgreSQL and installed-app acceptance remain pending.

## Original Team attendance commands (2026-11-05)

- Manual impact: Required. Managers with local staff-management capability can clock active staff in and close open attendance from the original Team page. The local authority records attendance and audit events. Local handover notes remain unavailable; no hosted attendance request is sent in local mode.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide verification: Pending by user's instruction and non-blocking; no PDF was edited.
- Verification: EV-220. Rendered original Team smoke exercised both idempotent local commands with cloud IPC rejected. PostgreSQL migration/command execution and installed-app acceptance remain pending.

## Original route inventory refresh (2026-11-05)

- Manual impact: No additional manual change for this checkpoint. The new build returns to the existing Bar page shell, navigation and Manage PIN flow; all feature actions continue to be documented alongside their workflow wiring.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide verification: Pending by user's instruction and non-blocking; no PDF was edited.
- Verification: EV-221. Static route inventory reports two existing POS display routes missing from the local shell; behavior acceptance remains pending for every route and wrapper.

## Reopen packaging attempt (2026-11-05)

- Manual impact: No additional operator change. The previous running app remains unchanged because package creation failed before an installer was produced.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide verification: Pending by user's instruction and non-blocking; no PDF was edited.
- Verification: EV-222. Root cause is the workspace path containing spaces plus no Python interpreter for node-gyp. Resume from the already successful Hospitality POS source build; do not touch saved app data.

## Original Staff page local identities (2026-11-05)

- Manual impact: Required. The established Staff screen lists local identities and creates manager/cashier accounts in the local Bar authority. Staff ID and PIN are handed to the operator in person. Local identity edits, PIN resets, suspension and archive remain unsupported in this screen.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide verification: Pending by user's instruction and non-blocking; no PDF was edited.
- Verification: EV-223. Original Staff page Chromium smoke and local adapter tests passed. Full regression/build evidence is appended when final verification finishes.


## Original Accounting Pro Chart of Accounts (2026-11-05)

- Manual impact: Required. The original chart page can list accounts, create/deactivate versioned accounts, and post a balanced dated opening journal locally when the local service readiness check passes. Explain normal debit/credit behavior and safe retry. Other Accounting Pro subledgers remain unavailable locally and explicitly show that no hosted request was made.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide: Pending by user's instruction and non-blocking; no PDF was edited.
- Verification: EV-224. Adapter 9/9, rendered page 1/1, combined local tests 40/40, full Bar regression 110/110, renderer typecheck and production build passed. SQL-level and installed-app acceptance remain pending.


## Local route availability boundaries (2026-11-05)

- Manual impact: Required. Local Bar navigation keeps unsupported Restaurant/Stock Pro/Accounting Pro screens visible but explains that their local workflow is not available and no hosted request was made. Cloud Restaurant behavior is unchanged. Display links are similarly guarded pending their local contract and multi-device qualification.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide: Pending by user's instruction and non-blocking; no PDF was edited.
- Verification: EV-225. Route mapping, Modern Bar suite, renderer typecheck and production build passed.

## Floor Plan and Kitchen Display local availability (2026-11-05)

- Manual impact: Required. In local Bar mode, Floor Plan and Kitchen Display now explain that a verified local workflow is not available and no hosted request was sent. Their existing cloud Restaurant behavior is unchanged.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide: Pending by user's instruction and non-blocking; no PDF was edited.
- Verification: EV-227. Route mapping tests passed 13/13, combined event/Open tabs/route tests passed 50/50, renderer typecheck passed, and the final Hospitality POS production build passed.

## Original General Ledger local read path (2026-11-05)

- Manual impact: Required. Accounting Pro's original General Ledger now displays outlet-scoped local journal entries and trial balance in read-only mode. Manual journals, reversals, POS mappings/posting and exports remain unavailable locally. Do not switch to hosted Accounting to perform these actions for a local Bar. Refresh the ledger before relying on page totals; paging stops with a visible error if the ledger changes mid-session.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide: Pending by user's instruction and non-blocking for this software checkpoint. No PDF was edited.
- Verification: EV-228. Original-page rendered smoke passed 1/1; combined route/adapter/rendered tests passed 19/19; renderer typecheck and Hospitality POS production build passed. Migration 0089 database test was blocked by the isolated PostgreSQL guard because no configured isolated cluster was available.

## Removed unused replacement Modern Bar page (2026-11-05)

- Manual impact: No manual update required. The deleted `BarLocalWorkspace.jsx` page was already unrouted and absent from the built renderer; the original POS and Manage pages remain active. Local authority and saved setup code remains in place.
- Customer PDFs, quick-start, screenshots, and packaged guide work remain pending by the user's instruction and non-blocking. No PDF was edited.
- Verification: EV-235. Source reference scan is clean; route and production build verification is pending.

## Original Accounts Payable local draft capture (2026-11-05)

- Manual impact: Required. In local Bar mode, managers with accounting management access can capture invoice drafts from active suppliers and local chart accounts. Invoice tax is entered as a percentage per line; the local authority calculates totals. A different manager must approve the invoice before it posts to the ledger. A different manager also approves each payment; the local authority enforces the current outstanding balance and commits the payment and ledger entry atomically. Credit notes, supplier statement reconciliation, payment reversal and export actions remain unavailable locally. The original page explicitly says that no hosted request is made.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide: Pending by user's instruction and non-blocking. No PDF was edited.
- Verification: EV-234. Adapter and rendered draft-capture original-screen checks passed; adapter approval/payment retry checks and renderer typecheck passed. Database command, installer and saved-setup acceptance remain pending.

## Original Accounts Payable local read path (2026-11-05)

- Manual impact: Required. The original Accounts Payable page now displays local supplier invoices and locally derived paid/outstanding totals. It is read-only in local Bar mode. Invoice approval, recording payments, credit notes, supplier statement reconciliation and exports are not connected locally; do not use hosted Accounting as a fallback for a local Bar.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide: Pending by user's instruction and non-blocking for this software checkpoint. No PDF was edited.
- Verification: EV-229. AP adapter and route/rendered checks passed 16/16; original page Chromium smoke passed 1/1; renderer typecheck passed. No new SQL was added.

## Original Stock Pro stock control local path (2026-11-05)

- Manual impact: Required. The existing Stock Pro workspace now reads local stock health, movement history and posted count history, and supports local item creation/editing and positive stock receipts. Count creation/posting and manager-approved waste are directed to the established Hpos Stock screen, which already has the local count/recovery and waste command workflows. The local Stock Pro screen does not create cloud drafts and must not fall back to hosted inventory.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide: Pending by user's instruction and non-blocking for this software checkpoint. No PDF was edited.
- Verification: EV-230. Original-page Chromium smoke passed 1/1; route/adapter/rendered checks passed 17/17; renderer typecheck passed; full `test:bar-local-electron` passed 110/110; and the Hospitality POS production build passed. The output includes the original Stock Pro page and contains no replacement `BarLocalWorkspace` chunk.

## Original Lots & Expiry local history (2026-11-05)

- Manual impact: Required. The original Lots & Expiry screen shows outlet-scoped receipt history for dated lots from the local authority. It labels quantities as received quantities because local Bar does not allocate sales to lots or track per-lot remaining balances. Lot registration, expiry corrections and lot-specific write-offs are hidden; use the original Stock page for manager-approved waste.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide: Pending by user's instruction and non-blocking for this software checkpoint. No PDF was edited.
- Verification: EV-231. Combined adapter/route/rendered checks passed 19/19 (including the local receipt-history adapter and Chromium screen); renderer typecheck passed; full `test:bar-local-electron` passed 110/110; and the Hospitality POS production build passed. No replacement `BarLocalWorkspace` output chunk was emitted.

## Original Purchasing Pro local read path (2026-11-05)

- Manual impact: Required. The established Purchasing page reads local suppliers, outlet purchase-order summaries and complete order/line details from the local authority. It labels the local outlet scope and displays authoritative ordered/received quantities and costs. Supplier edits, order creation/approval/receiving, email and export remain unavailable in this page; do not use cloud Purchasing for a local Bar.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide: Pending by user's instruction and non-blocking for this software checkpoint. No PDF was edited.
- Verification: EV-232. Purchasing/Stock adapter, route and rendered checks passed 21/21; renderer typecheck passed; full `test:bar-local-electron` passed 110/110; and the Hospitality POS production build passed. The built renderer has the original Purchasing and Lots & Expiry chunks and no `BarLocalWorkspace` reference.

## Original Purchase Suggestions local read path (2026-11-05)

- Manual impact: Required. The existing Suggestions page now calculates local reorder gaps from outlet stock and reorder points. It labels the values as suggestions and does not assign a supplier or create a purchase order. Preferred supplier assignment and approved order creation remain pending local contracts; no cloud Purchasing fallback is available in local Bar.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide: Pending by user's instruction and non-blocking for this software checkpoint. No PDF was edited.
- Verification: EV-233. Adapter, route and rendered original-screen checks passed 23/23; renderer typecheck passed; full `test:bar-local-electron` passed 110/110; and the Hospitality POS production build passed. The original suggestions chunk is present and the renderer has no `BarLocalWorkspace` reference.

## Staff shift close local guidance (2026-11-06)

- Manual impact: Required. The original Staff shift close page links to local Team/attendance, My Cash-up and Cash & close. EV-260 also wires personal Till handover in this screen: another staff member enters their PIN to approve the manager's exact blind cash count. Attendance remains in Team. Shared-drawer close is still pending locally. No cloud request is sent from the local Bar path.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide: Pending by the user's instruction and non-blocking for software work. No PDF was edited.
- Verification: EV-239 covers the original local route. EV-260 covers the personal handover adapter, protected recovery, rendered screen and disposable HTTP path. Neither qualifies the installed saved profile or the pending shared-drawer workflow.

## Accounting Pro General Ledger local query schema repair (2026-11-06)

- Manual impact: Required. Migration 0090 repairs the original read-only General Ledger and trial-balance local query against the existing global account-code schema. Journal records remain business/outlet-scoped through their originating operations; no financial mutation or customer-visible ledger controls were added.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide: Pending by the user's instruction and non-blocking for software work. No PDF was edited.
- Verification: EV-240. The AP, banking, tax, payroll, budget, ledger/trial-balance and source-to-GL disposable PostgreSQL checks passed 11/11 after all 90 migrations; contract-surface and HTTP routing checks passed 6/6 on a separate fresh disposable cluster; service typecheck passed; and staged-server verification checked 1,988 files. The installed saved service has not been upgraded.

## Accounting Pro Bank Reconciliation local workflow (2026-11-06)

- Manual impact: Required. The original Bank Reconciliation screen now supports local bank-account setup linked to an active asset account, CSV statement-row import, and reconciliation of one statement line to exact posted journal or supplier-payment evidence. The service enforces manager capability, business/outlet scope, amount equality, uniqueness, idempotency, and an audit trail. Local CSV import requires date, description, debit, credit, and the bank's unique reference; the local schema stores signed transaction amounts and references but does not store opening/closing statement balances.
- Draft reconciliation packets, partial allocation proposals, exception review, period locking and export remain unavailable in local mode; the page says so. There is no hosted fallback. Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide remain pending per user direction; no PDF was edited.
- Verification: EV-241. Adapter/scope/candidate and original-route checks passed 18/18; renderer and service typechecks passed; Hospitality POS build passed; the isolated PostgreSQL accounting suite passed 6/6 after 91 migrations, including rejection of journal evidence from another outlet of the same business; fresh contract-surface/HTTP routing checks passed 6/6.

## Accounting Pro tax working papers local workflow (2026-11-06)

- Manual impact: Required. The original Tax working-papers screen now reads complete outlet-scoped local tax-code and monthly draft snapshots. Managers can version reference tax codes and generate a draft from posted POS sales and approved supplier invoices. Draft revisions retain the database source hash and always state that statutory filing is external.
- Local Bar does not supply jurisdiction-specific tax advice, adjustment/debit/credit-note entry, independent review/approval, filing evidence or export in this route. No hosted Accounting request is made. Confirm tax treatment and complete external review/filing with the tax authority or adviser.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide remain pending per user direction; no PDF was edited.
- Verification: EV-242. Tax adapter and original-route tests passed 20/20 together with bank checks; the isolated extended Accounting suite (EV-241) covers tax draft snapshot/hash and idempotency; renderer typecheck passed. A proposed rendered Chromium smoke exceeded its 60-second timeout and was removed; no rendered result is claimed.

## Accounting Pro local budget workflow (2026-11-06)

- Manual impact: Required. The original Budgets page now supports versioned budgets for a selected period, using active local revenue/expense accounts, and shows actual amounts from complete local journal entries scoped to the same outlet and consistent database watermark. Updates carry the expected budget version and a stable recoverable operation.
- Local Bar does not provide the cloud annual monthly matrix, templates, separate budget approval or export in this workflow. Users should compare the displayed budget/actual/variance for the named period; the app does not use hosted figures.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide remain pending per user direction; no PDF was edited.
- Verification: EV-243. Budget adapter and original-route tests passed 17/17; renderer typecheck and Hospitality POS production build passed. No local database mutation was used for these UI checks; the versioned budget SQL/actual calculation contract is covered by the isolated PostgreSQL accounting suite in EV-241.

## Accounting Pro local financial statements workflow (2026-11-06)

- Manual impact: Required. The original Financial Statements page now reads a complete outlet-scoped local journal snapshot and the chart at a matching watermark, then presents a local balance sheet and selected-period income statement. A non-zero balance sheet difference remains visible as an error for investigation.
- Local cash-flow classifications, period-close/reopen controls and statement export are unavailable in this route and the original local page says so. No hosted data or fallback is used.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide remain pending per user direction; no PDF was edited.
- Verification: EV-244. Financial-statement adapter and route checks passed 26/26 together with tax, budgets and bank; renderer typecheck passed; Hospitality POS production build passed on 11 November 2026 after the current source additions.

## Original Bar vouchers on local authority (2026-11-11)

- Manual impact: Required. The existing Bar vouchers route now shows a complete outlet-scoped local voucher list and issues local stored-value liabilities through the atomic voucher command with manager approval. Ambiguous outcomes retain the same operation ID; unrelated pending operations block issuance. Voucher redemption remains through the original POS sale flow.
- External provider/global vouchers and cloud voucher records remain unavailable in this route. Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide remain pending per user direction; no PDF was edited.
- Verification: EV-245. Voucher API and original route suites passed 20/20; renderer typecheck passed; Hospitality POS production build passed. No live/saved database was used for UI verification; isolated voucher command evidence remains in the service test record. Rendered/installed acceptance remains unverified.

## Original Accounting Pro Payroll local run workflow (2026-11-13)

- Manual impact: Required. The existing Payroll page now reads local outlet-scoped run summaries and manager-only opaque employee-reference lines. An authorized manager can create a draft from an approved external payroll calculation, prepare a hashed snapshot and finalise it with a different manager's local approval PIN. The local service writes the balanced payroll journal atomically. The screen explicitly marks wages unpaid and statutory filing external.
- Local Bar does not calculate statutory wages, store employee names/bank details, manage attendance or effective-dated employment terms, export or settle payments, or record statutory filing evidence. Operators must complete those steps under their established payroll process outside this local screen. No hosted Accounting request is made in local mode.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide remain pending by user direction and are non-blocking for this software continuation; no PDF was edited. Do not treat the local workflow as a customer-ready payroll release.
- Verification: EV-246. Payroll adapter/route, rendered original page, isolated PostgreSQL finance-record query, renderer/service typechecks and Hospitality POS production build passed. The installed saved service was not upgraded or reopened.

## General Ledger failed-read recovery state (2026-11-14)

- Manual impact: Required. When the active journal/trial-balance read fails, the original General Ledger now tells the operator that the list could not be verified, hides rows from a prior filter/read, and offers the existing Refresh action. This does not change journal posting or approval controls.
- Verification: EV-247. The original rendered page smoke passed with a simulated local query failure followed by successful refresh; renderer typecheck and Hospitality POS production build passed.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide remain pending by user direction and non-blocking for software work; no PDF was edited.

## Original Bar Team roster and login recovery (2026-11-14)

- Manual impact: Required. The existing Team workspace now opens its original roster tab in local Bar mode. It reads complete local staff and roster snapshots, schedules through the local atomic command, and requires a reason to cancel a versioned scheduled shift. An unresolved command blocks another roster change and can only be retried with the same saved operation. Local sign-in now accepts staff email and password only; the Staff ID/PIN shortcut was removed from this login page. Staff PIN approval and till/operator PIN workflows remain separate. The Back to Welcome button performs the existing explicit business-workspace handoff; unresolved local operations block that handoff and preserve the saved Bar profile.
- Desktop app update checks and installation are not supported from local Bar mode. The sign-in screen gives neutral availability guidance and no longer exposes a dead Update Software button. Local signed server-package maintenance is separate; the Manage > Local authority package path does not update the Electron app. App release delivery, authenticity/compatibility checks, and pending-work-aware install orchestration remain pending. No Command Central/hosted business release-gate check is used, and no unavailable check is described as “up to date.”
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide remain pending by user direction and non-blocking for source work; no PDF was edited.
- Verification: EV-248. Local roster adapter/route and login source checks passed **21/21**; rendered Chromium login flow passed **1/1**; fresh isolated PostgreSQL `db-workforce.test.mjs` passed **1/1** after all service migrations; renderer, main-process and Bar service typechecks passed; Hospitality POS production build passed. The already-running installed application was not restarted while the user was testing it.

## Original Bar Control board local workflows (2026-11-14)

- Manual impact: Required. The established Control board reads complete local checklist/template/incident snapshots. Managers can start a checklist, mark an item complete with version checking, log incidents, and resolve incidents through the local authority. Uncertain commands retain their operation ID for retry. The local alert feed is not implemented; the board states this and does not claim overall readiness or a clear alert queue.
- No cloud alert data/cache is read from the local Control board. The Restaurant cloud path remains unchanged.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide remain pending by user direction and non-blocking; no PDF was edited.
- Verification: EV-250. Focused API/route checks passed **18/18** plus the local service contract test **1/1**; renderer typecheck passed and the Hospitality POS production build passed. Rendered and installed acceptance remain unverified; the running app and saved Bar database were not changed.

## Original Bar Control incident recovery and local readiness (2026-11-14)

- Manual impact: Required. When an incident result is unknown, the original dialog now shows the exact saved incident and operation ID with an explicit retry action. Any edited incident is protected as a separate draft through closing and reopening the dialog. Operators must confirm the saved incident first; the UI reports which incident was confirmed and does not imply that the edited draft was submitted. Setup Readiness in local Bar mode reports only the authenticated local authority's core service gates and links to known local blockers; it explicitly does not certify hardware or complete venue commissioning.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide: Pending by the user's instruction and non-blocking for software work. No PDF, screenshot, approved manifest, or packaged guide was edited or approved.
- Verification: EV-251. The original rendered incident dialog passed its close/reopen, changed-draft, exact-A-retry, and subsequent-B-submit scenario with synthetic IPC and no hosted calls. Local readiness parser/route, adapter, protected store, runtime IPC, original route and service contract checks passed **52/52**; renderer and main-process typechecks and Hospitality POS production build passed. The installed app and saved customer database were not changed.

## Original Stock Pro Lots & Expiry screen local balance and waste workflow (2026-11-14)

- Manual impact: Required. The original Stock & Purchasing workspace includes its Lots & Expiry tab in local Bar mode. It reports current lot balances and FEFO status from the local stock ledger. Stock carried forward from before lot tracking retains an unknown-provenance label; operators must not treat it as a supplier lot. Recording waste from an expired lot requires the selected lot's current version, a reason, and approval from a different manager; the local service posts the stock movement and audit record atomically. Expiry corrections are not supported by the current local command contract; operators should enter correct batch details when receiving stock.
- Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide remain pending by user direction and non-blocking for software work; no PDF was edited. EV-252 records the focused adapter/route checks, renderer typecheck and source build. Installed saved-setup acceptance remains separate.

## My Shift after a completed local handover (2026-11-14)

- Manual impact: Required. My Shift treats a valid, closed local shift as history and can offer a new shift; if that latest cash-up was returned for correction, the page directs the operator to My Cash-up before starting another shift there. A saved shift start retains its opening float and operation ID for an exact retry; older ID-only records can only be retried through their existing journal entry. If a committed start cannot be read back, Refresh checks the matching receipt before clearing the saved attempt. This is a renderer recovery improvement, not a new server-side restriction. Retrieving older returned cash-ups after a later shift opens remains an outstanding workflow gap.
- Verification: focused My Shift adapter, saved-attempt and original rendered-page checks passed 12/12 with synthetic service responses; renderer typecheck passed. The rendered checks cover rejected counts, failed reads, changed retry amounts and matching-receipt recovery. Installed and real-database acceptance remain open. Customer PDF/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide work remains pending by user direction.

## Earlier returned cash-ups and original business chooser (2026-11-14)

- Manual impact: Required. My Cash-up can open an operator's earlier returned count for correction, including after a later shift has opened; the list is limited to that operator and outlet. A pending handover must be resolved before changing the selected count. The original business chooser and login are used for selecting a saved Bar, and an unreadable Bar displays an error while preserving its saved setup.
- Verification: EV-254 and EV-255. Actual installed saved-setup acceptance remains open. Customer PDF/manual, quick-start, screenshots, manifest and packaged guides remain pending under the user's instruction; none were edited.

- EV-256 corrects the returned-count rule when the operator has opened a tab in a later shift. The operator can correct the historical count without settling that later tab; the active shift still cannot be handed over with open tabs. This affects workflow guidance, so the deferred guide updates remain required.

## Original Staff Performance in local Bar mode (2026-11-14)

- Manual impact: Required. The existing performance tab displays signed local sales and corrections by the staff member who processed each ledger entry, including tips. A correction may be attributed to a different person from the original sale. Attendance hours include closed periods only, and the report is not a payroll calculation. Access requires the Accounting & Workforce add-on and the local service's staff-management and POS-reporting permissions. Unavailable or incomplete results are withheld.
- Verification and limits: EV-257. Customer PDF/manual, quick-start, screenshots, manifest and packaged-guide updates remain pending by user direction. Installed saved-setup acceptance remains open.

## Bar server payload freshness (2026-11-14)

- Manual impact: No manual update required. EV-258 changes internal build and staging checks; it adds no operator controls or setup steps. It does not approve or install a customer release.

## Delegated personal cash-up authority foundation (2026-11-14)

- Manual impact: No manual update required yet. EV-259 adds a server contract that is not exposed in the operator screen; the completed PIN handover workflow will require manual and quick-start assessment when wired. Customer PDFs and guides remain pending by user direction.

## Original Staff shift close: local personal cash-up handover (2026-11-14)

- Manual impact: Required. The existing Staff shift close screen now lets an authorised manager choose another staff member's open personal Till shift, enter the blind physical cash count, and have that staff member approve the exact count with their private PIN. The local authority closes the Till shift and submits the cash-up atomically, retaining both staff and manager identities for audit. Attendance is not changed by this handover; staff attendance remains in Team. An unresolved handover keeps its original count and approval for retry. The PIN is never stored in the recovery record.
- Shared-drawer close and attendance handover are not available through this local screen; it explains the shared-drawer limitation and does not send a cloud request. Do not instruct operators to use the per-person handover for a shared drawer.
- Verification: EV-260. Customer PDF/manual, quick-start, screenshots, approved manifest/checksum and packaged offline guide work remain pending by user direction; no PDF was edited.


## 15 November 2026 — saved Bar profile encryption context

Manual impact required for same-window opening/recovery: the original saved Windows profile and its encryption key are retained, with no credential reset or business recreation. Existing Welcome/login/screens remain. Internal implementation and native evidence are recorded in TAKEOVER_2026-11-15.md; actual saved-profile/installed walkthrough is pending. Customer PDF/manual/quick-start/screenshots/approved manifest and packaged guide edits remain deferred by explicit user instruction.

## 15 November 2026 — shared physical drawer recovery

Manual impact required before customer release. The existing shared-drawer workflow now keeps each pending opening, movement, handover count, closing count, review or shift handover in the existing OS-encrypted recovery store, scoped to the active Bar outlet and exact operation. A pending count/movement must be retried with the original values and operation; an uncertain result must not be entered again as a new action. The operator or approver PIN is never stored. The marker clears only after a committed or refused terminal result is recorded in the local operation journal. Customer PDFs, quick-start, screenshots, approved manifest/checksum and packaged offline guides remain pending at the user's direction. Source/build and installed behavior remain subject to final task verification; see EV-261.

## 15 November 2026 — original Settings destination in local Bar mode

Manual impact: required. The existing Settings destination now reads local authority settings and writes only supported tax, receipt, discount-policy and stock-policy keys through a scoped, versioned, retryable local command. Enabling below-zero stock sales requires confirmation. Cash handling, local business identity and add-on access are read-only here; device setup remains under System Health. The operator must retry an uncertain save with the same saved operation. The cloud Settings workflow is unchanged. Customer PDF/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide work remain pending and non-blocking at the user's direction.

Verification status: the Hospitality POS production build passed after the source change. No tests or saved-database/service migration were run in this continuation per user direction. Local runtime acceptance remains pending.

## 15 November 2026 — restore original Manage entry for local owners

Manual impact: required. The existing Manage rail entry and original workspace list are now visible to local owner/manager roles even when a legacy local capability snapshot omits the usual manager capability. This only exposes navigation; the Manage PIN gate, each destination's capability check, and the local service's authorization remain in force. No replacement pages were added. Customer PDF/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide work remain pending and non-blocking at the user's direction.

Verification status: final `npm.cmd run build:hospitality-pos` passed after the navigation adjustment; no tests or saved-database changes were run per user direction. Installed saved-profile acceptance remains pending.

## 15 November 2026 - local Accounts Payable payment reversal

Manual impact: required. The existing Accounts Payable page now shows local supplier payment history and allows an authorized manager to request reversal of an unreversed posted payment with a dated reason and a different manager's approval PIN. The original payment and journal are preserved; the local authority records the linked reversal. Supplier statement reconciliation, credit notes and external statement import remain unavailable in local mode. Customer PDFs and guides remain pending/non-blocking by user direction. The affected-source build passed; runtime acceptance remains pending.

## 17 November 2026 - six-area local Bar completion (manual-impact assessment)

Manual impact: REQUIRED before customer release. All work reused the original Hospitality POS pages, navigation and Manage button; no replacement operational interface was added.

- Welcome/login/switching: the saved Bar's actual business name is now shown at the sign-in panel before a session loads; Back to Welcome, explicit local-Bar vs cloud-Restaurant selection, first-time Restaurant sign-in and per-business session/cache/queue isolation are unchanged. Operators must still use the existing business chooser to switch.
- Staff/PIN/attendance/shared drawer: staff now enter their own PIN for local clock-in/out; optional role and expected hours are recorded; a bare clock-out is refused while an open Till shift needs cash-up handover. The shared physical drawer can be opened, moved, counted, handed over, submitted and reviewed from the original Cash & close / Shift close screens. Uncertain operations keep their exact saved request, operation ID and approval for same-key retry; the PIN is never stored.
- Stock Pro: historical recipe variance is now derived from frozen sale-time recipe snapshots, with an explicit basis label and an unsnapshotted-line count instead of silently applying today's recipe. Purchase-order cancellation, direct lot registration, expiry-date correction and authoritative stock valuation are available locally; traceability-only lots do not change on-hand stock or FEFO allocation. Supplier email/PDF remain explicitly unavailable locally (no local mail/document provider).
- Accounting/workforce/multi-outlet: journal reversals, configurable POS mappings and deterministic order posting, supplier statements and credit notes, bank reconciliation packets and outlet administration are now authoritative local workflows with maker/checker approval and immutable original journals. Payroll statutory calculation/filing and external payment settlement remain external-required by design.
- Updates/settings/recovery/training: cash-model changes are available but refused by the server while open shifts, active drawer periods or unreviewed cash-ups exist. Existing Recovery and Replacement-PC panels are now reachable from System Health. Desktop release delivery remains truthfully reported as unsupported and separate from signed local-service updates. Existing training isolation and System Health permissions are preserved.
- Remaining screens: floor/tables, reservations/waitlist, kitchen/stations/analytics, customer and bar displays now use real scoped local contracts through the original screens; their previous "not available in local Bar mode" fences were removed.

Customer PDF/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide checks remain explicitly pending and non-blocking at the user's direction. This assessment does not establish commissioning.

## 22 November 2026 — source integration follow-up

Manual impact remains **required** for a customer release. This continuation changes operator-facing behavior on original pages:

- Attendance on the existing Team/Staff workflow requires the selected staff member's own PIN; a clock-out with an unsubmitted Till cash-up is refused with direction to complete the cash-up/handover first.
- The existing shared-drawer shift-close screen can rediscover an encrypted, outlet-scoped handover after interruption. The operator must use the saved count and retry the exact operation; older saved entries without a target staff ID require explicitly selecting the person. Approval PINs are not stored.
- Stock Pro recipe-variance reporting distinguishes frozen sale-time recipe/cost evidence from old sales that lack snapshots. It must not be described as a physical waste count or retrospectively valued using today's recipe. The existing Purchase Suggestions page now saves preferred suppliers per outlet through the local service and retries the exact saved operation. A supplier change clears the old supplier's remembered cost; the operator enters the new order's cost before creating its manager-approved purchase order.
- The existing System Health update controls require manager authorization, an approved signature key, no unresolved local operations, and a successfully verified encrypted pre-upgrade backup before installing. Signed desktop releases are not available until trust-key provisioning is complete.

Customer PDF/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide work remain pending at the user's explicit direction; no PDF was edited. This pending documentation work is not a source-build blocker, but the documented customer-document and commissioning gates still apply before customer release.

## 22 November 2026 — original customer-profile parity

Manual impact: required. The existing Customers & loyalty page now supports local edits to a customer's name, contact details, service notes, and explicitly recorded marketing permission. Each save checks the profile version, audits changed field names and consent state without copying note contents into the audit, and keeps the exact payload and operation ID for same-operation recovery. Customer visit/spend totals, outstanding credit, and loyalty balance come from local customer, sale, credit, and loyalty records. Editing is available only to an authenticated operator with `customers.manage`; all profile records remain in the local Bar business. The approved customer PDF/quick-start, screenshots, checksums, and packaged offline guide remain pending by user direction; no PDF was edited.

Updater implementation follow-up: after backup verification the installer identity is compared with the originally selected signed package. Immediately before Windows process creation, a helper opens the staged executable with sharing that denies new writes/deletes, checks its signed digest and byte length under that handle, then starts it before releasing the handle. An indeterminate launcher result retains the pending marker and blocks a second attempt. The public trust key remains unprovisioned and desktop app installation/live acceptance are deferred; this source behavior has not been exercised on the saved application. Customer PDF/quick-start and packaged-guide work remain pending as described above.

## 22 November 2026 — Payroll, Stock Pro consistency and isolated practice entry

Manual impact: required before customer release. The existing Accounting Pro Payroll page now records effective-dated pay terms, approved regular/overtime time, sourced configurable rules, independently approved calculations/posting, and audited payment/register exports. Operators must use their approved payroll source for configured calculations; the local feature does not supply statutory rates, claim legal compliance, settle bank payments or file with government. The existing System Health page now includes an entry to the isolated practice workspace, which uses a separate local profile/database and sample catalogue. Existing Stock Pro combo/preparation views now stop if their component reads do not share one snapshot. No new page or replacement workflow was introduced. PDF/manual, quick-start, screenshot, approved manifest/checksum and packaged offline-guide edits remain pending by explicit user direction; they remain release documentation work, not a source-build blocker.

## 22 November 2026 — Staff access, period close and saved-operation recovery

Manual impact: **required before customer release**. The existing Staff page now offers local suspension/reactivation with an explanation and a different authorised staff PIN. The local service revokes the selected staff member's sessions; uncertain results retain the exact action for retry. Existing-staff PIN change/reset is not available in local mode; the page says so and does not use cloud writes. The existing Balance Sheet page now presents a business/outlet-scoped close checklist, prepare, independent approval, close and reasoned reopen. The checklist only proves local records and must not be represented as proof of bank settlement or statutory filing. Expense and voucher actions retain damaged/incomplete recovery records and require successful exact-intent persistence before dispatch. Display/station read failures are visible and retryable in the existing pages. Migration 0129 and other local migrations have not been applied. Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide changes remain pending by explicit user direction; no PDF was edited.

## 22 November 2026 — Rabafi first-run status and recovery navigation follow-up

Manual impact: **required before customer release**. The original readiness screen now identifies an authenticated, connected local service separately from trading setup, directs a first product to the existing Products page and leaves unknown authority faults blocked. Original Products, Stock and Sell distinguish a confirmed empty catalogue/stock list from failed or incomplete reads. The existing Settings destination now honors Subscription & Access links; Manage Data & Backup opens local database protection and recovery. The original Local recovery tab has a compact status overview and collapsible history/advanced controls with timezone-explicit selected recovery targets. No customer guide or PDF was edited because those edits are explicitly pending; screenshots, guide manifest/checksum and package/open-offline checks are pending too.

## 23 November 2026 — original Welcome replacement-Bar recovery and status corrections

Manual impact: **required before customer release**. The original Welcome/business chooser can open “Restore an existing Bar” without creating a new Bar. The existing local setup screen prepares an isolated local service, asks the operator to choose an off-computer recovery kit and a separately saved key, and requires a user-selected recovery time. The app copies the kit files into a service-readable protected staging folder; the local service authenticates the recovery set before restoring it. The passphrase stays in memory for the import request and is not saved. The restored candidate remains read-only until external old-host/storage fencing and reconciliation are verified. Do not instruct operators to re-enter an uncertain restore under a new request ID or treat a built source as an installed restore. Settings now explains local fields and shows unavailable fields as unavailable; subscription facts remain locked when verification is unknown. Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide work remain pending by the user's direction; these are not source-build blockers.

## 23 November 2026 — Legacy local receipt identity parity

Manual impact: **required before customer release**. The existing Legacy local Bar receipt path now re-reads the selected saved sale and business identity through complete authenticated scope-verified service queries. It prints the saved receipt prefix, tax-mode label, VAT/contact fields, and that sale's immutable footer snapshot where present; a historical receipt with no footer snapshot does not borrow today's message. Receipt contact email is shown only as business contact and does not send receipts. Legacy ESC/POS remains text-only and cannot print the business logo; the original Modern Windows/PDF receipt output can show the authenticated local logo. Cloud receipt behavior is unchanged. The built service/UI still requires migration and installed/runtime receipt acceptance; do not print a customer receipt during source review. Customer PDFs/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide edits remain deferred by explicit user direction.

## 24 November 2026 — liquor count lookup and close report mobile-money evidence

Manual impact: **required before customer release**. The existing Stock Pro blind-count list can now be searched by product, lot or barcode; scanning a unique exact product barcode opens its lot, while duplicate barcode matches remain visible for the operator to choose the correct lot. The existing count still records whole bottles plus measured pours using the lot's saved conversion version and retains the local manager-approval and exact-retry controls. No assumed bottle size or conversion was added.

The existing Cash & close business-date report now records an operator-counted mobile-money amount as part of the exact independently approved close snapshot, compares it with the Till-expected amount and displays the difference. The report continues to state that an operator count does not confirm provider settlement; provider acknowledgements remain unavailable. A saved count must be retried with its original report snapshot and operation, not entered as a new close decision. Migration 0168 remains source-only. Customer PDF/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide edits remain pending by the user's instruction; no PDF was edited.

## 26 November 2026 — card statement evidence, owner setup and recovery status

Manual impact: **required before customer release**. The existing Cash & close approval now accepts a manual card-terminal statement net when the selected report contains card tenders, records its difference against local card tender entries on the exact outlet/business-date/report snapshot, and labels the result as unverified operator evidence. Till cash-up card counts remain a separate value, and no provider acknowledgement is inferred. The existing Subscription & Access action is owner-only at the local service; SMTP account configuration is owner-only while receipt delivery status remains available to receipt workflows. Payroll now requires an explicit included/excluded decision for every active employee before a period can be calculated or posted. Replacement recovery validates embedded logo bytes and reports unknown external-reference fields as blockers; the candidate stays read-only until full till reconciliation and old-host/storage fencing are proven. Customer PDF/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide changes remain pending by the user's explicit instruction; no PDF was edited.

## 27 November 2026 — discounts, comps, close export and recovery

Manual impact: **required before customer release**. The original Modern and Legacy Sell screens allow an ordinary manual discount up to 100%, require a reason, show the authority-calculated amount/tax, and require a different manager above the saved approval threshold. A free drink uses the dedicated Comp action: it identifies one exact sale line, requires a reason and a different manager's approval, removes tax, records zero due/no tender, and preserves stock/lot evidence. The menu value is a sales discount; the actual stock carrying cost should be COGS, but the current close report says that posting is not yet booked. Do not tell staff that the expense has reached the ledger until account mapping and journal posting are completed.

Cash & Close approval/export is bound to the exact saved snapshot. Manual card/mobile comparisons are not provider confirmations. Local Recovery has the owner-authorized offline till export hold and recovery-key process; explain that exporting freezes new till writes until verified reconnection to the promoted higher-epoch Bar. Physical recovery acceptance remains pending. Customer PDF/manual, quick-start, screenshots, approved manifest/checksum and packaged offline-guide work remain pending by explicit instruction; no PDF was edited.

## 29 November 2026 — comp carrying cost and cloud recovery discovery

Manual impact: **required before customer release**. A complimentary item is recorded in sales as a 100% discount, with tax removed and zero due. Its actual ingredient/liquor carrying cost is a separate COGS expense credited against Inventory, and may be posted only when the exact frozen stock movements prove the carrying value and the business has mapped its own COGS and Inventory accounts. A recipe-only cost is an estimate and must not be described as a posted expense. The existing close report identifies missing or unavailable cost evidence and keeps it as a review gap.

On a blank replacement PC, the original Welcome flow can sign in to a verified recovery account and list Bar scopes and signature-verified recovery-point metadata. It does not download, decrypt or restore a cloud package; use the existing off-computer recovery-kit workflow until a verified cloud-package conversion and isolated restore path are available. Cloud account credentials are not saved by the app UI and the main-process session is memory-only. Automatic cloud protection remains unavailable until its signer, complete package collector, scheduler and hosted receiver setup are provisioned. Local Bar trading does not depend on cloud status. Customer manual/PDF, quick-start, screenshots, approved manifest/checksum and packaged offline-guide edits remain pending by user direction; none were edited in this source change.
