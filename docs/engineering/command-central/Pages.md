# Command Central · page and function audit

14 December 2026 · Local source and isolated current renderer. The first four failures below are reproducible interaction defects. Their screens fail at different points. The customer identity issue is a separate risk even where no exception fires.

| Priority | What an operator sees | Reproduce or inspect | Impact and action |
|---|---|---|---|
| P0 | Company Activity opens a section error | Companies → select a customer → Activity. AdminCentral 1437 and 1440 use an unbound variable. | No customer timeline. CC01 and CC23. |
| P0 | Fleet Push opens a section error | Platform Operations → Fleet → Push. Fleet 295–299 references out-of-scope state and an undeclared form. | Operator cannot review the notice. Fix rendering first, restrict any actual bulk action under CC19. |
| P0 | Clicking a fleet customer name does nothing | Fleet 157 throws in the event handler for the second synthetic company. | A click handler error can escape the React boundary. The fallback also uses the first device. CC01. |
| P0 | A failed Leads read breaks the error view | Reject getMarketingLeads. AdminCentral 4436 renders an unavailable icon. | The operator cannot retry in context. CC01 and CC11. |
| P0 | A different customer's statistics appear under the selected customer | Open Reed House, immediately open Motswedi, let Reed finish last. The selected Bar shifts from 4 staff and 0 rooms to 71 staff and 93 rooms. | This reproduces a display mix-up. A wrong-target write was not performed or demonstrated. CC04, CC07 and CC09. |
| P0 | A failed licence refresh shows zeros and Live | Reject only getLicenses after nine valid licences. A second company lookup still succeeds. | Connection status is misleading. CC04. |
| P0 | Failed Today, Search and Bulk responses disappear | Use Check-states. Today has six zero counts, Search returns “No results” and the batch failure disappears after reload. | Operators may act on missing work or repeat uncertain work. CC04, CC05, CC06 and CC23. |
| P0 | Dormant admin password-reset logic has an ambiguous recipient | Inspect AdminCentral 972–979. No live opener was found for this password modal. The dormant code chooses the first admin. The staff PIN action is distinct. No credentials were changed. | Multiple administrators require a verified selection. CC09. |
| P0 | Status-only fallback can discard typed support text | AdminCentral 2200–2208. Simulate an absent message adapter in a future test. | Never offer success without a message receipt. CC10. |
| P0 | Committed invoice, payment, activation or release actions may be retried with a different ID | AdminCentral 3027 and 3069, SubscriptionRequests 154, Releases 491. | A client retry hazard. No duplicate charge was performed or proven. CC02, CC13, CC15 and CC20. |
| P0 | Audit search misses a later match | Check-states supplies 100 events and searches the last one from the first page. The displayed result is empty. AdminCentral 2493–2516 filters the page. | The summary omits the company filter, and exports at 2564 and 2581 use logs before local text filtering. CC23. |
| P1 | Search loses the exact ticket and profile masks navigation | Search a ticket, select it, press Ctrl+K and then Licensing. | Profile precedence and local hub state require extra navigation. CC03 and CC05. |

## Controls that look available or complete but are not

- Both ticket and broadcast trash icons were clicked with fake data. Neither presented a review or called a delete adapter. The ticket dialog compares a boolean to a string at 2472. Broadcasts never mounts its confirmation. Remove the dead affordance until a safe, authorised archive or removal flow exists. Do not simply enable irreversible deletion.
- In the selected company detail, Reset staff PIN is wired. The PWA editor has no active openPwaManager caller here. The password modal never receives a non-null target. These are dormant code paths in this view. Verify any other entry point independently. A visible PIN button cannot substitute for the other two functions.
- In AccountingDashboard the loading flag is written but unused for rendering. In Notifications Events the caught error is stored but not rendered. Activity sets up pagination but does not render page controls. In Leads the interest-filter setter is unused. In Releases setStatus is unused while updateRollout is wired. Document and test reachable controls before migrating any older handler.

## Coverage and limits

- The master entry is in src/renderer/src/App.jsx 1904–1916. The separate setup route is at 1979. AdminCentral is the visible shell. The current flow uses eleven navigation entries, additional aliases, lazy subtrees and a profile overlay. AdminToday is mounted inside the overview. [UX](UX.md) maps the old destinations to the proposed ones.
- [Actions](Actions.csv) is the structured version of the 101 reviews below. [Functions](Functions.csv) separately indexes 1,405 functions, hooks, callbacks and JSX references, including anonymous transforms and repeated bindings. That total is a locator count, not a claim of 1,405 independent features or executed test cases. Each row is assigned to the action enclosing its starting line. A multi-action owner requires its child rows as well. [Source](Source.csv) pins source samples. Resolve later changes by name.
- [Bridge](Bridge.csv) maps 112 renderer method references including lookups through helper keys to preload and main. Domain and SQL columns are static navigation aids. Verify dynamic aliases, data shapes, grants and later migrations in context. See [verification](Verification.md) for test boundaries and the separate results register.
- **M** means the view or interaction was mounted on synthetic data. Each source observation within it still needs its own assertion. **S** denotes a source inspection. **R** denotes a risk under an additional condition, requiring targeted reproduction. **L** means a dormant or alternate path. An improvement is a prescription even if no defect exists. The numbers refer to lines in the audited checkout.
- Earlier review images and the newer Rendered and States folders are separate fixtures. The fictional company that is called a Bar is a vocabulary and navigation example, not a proof of valid commercial eligibility. Verify eligibility using an explicit persisted profile and actual catalogue IDs in future tests. Empty sample screens cannot establish healthy backend behaviour.

## Repetition and missing capabilities

1. Dashboard, AdminToday, the executive cockpit and Notifications overlap. Separate work, evidence, delivery and reporting, with one link to the source case. Four competing urgency counts should never require a manual comparison.
2. Companies detail and Client360 repeat identity, statistics and actions. Merge into one customer workspace with a quick preview. Support, access, billing and devices should deep-link into it without losing their starting filters.
3. Raw feature controls and commercial overrides solve different problems. Keep a single governed entitlement path. Preserve restricted noncommercial settings where required. Guard against accidentally mounting FeatureFlags, LegacyOverrideDesk, ReleaseControl or ReleaseRollout merely because a file still exists.
4. The office mixes recurring fees, booking payments, vendor invoices, expenses and customer operational information. Keep distinct books and labels, with separately authorised drill-downs. A new financial dashboard alone cannot reconcile contradictory definitions.
5. Missing support capabilities include source-level freshness, record search, case owner, dated follow-up, private notes, a current-versus-last-known access explanation, evidence of local application and a list of unresolved operations. Implement with authority and evidence before exposing controls.

## Page-by-page detail

## AdminCentral

### C001 · Account identity, plan, trial and usage helpers

**S · AdminCentral 1–195 · CC12**  
119–195 collapse choices around a lodge. Workbench also keys by product. Multiple assignments can present different plans across pages.

**Required result.** Use one product-aware selector. Test two active products plus expired legacy rows in both orders.

### C002 · Dates, money and attention ranking

**S · AdminCentral 196–276 · CC06**  
196–276 formatting and usage ranking are local to this screen. Unknown usage has its own branch.

**Required result.** Display measurement time and source. No usage row must mean unknown, never unlimited or zero.

### C003 · Copy, shortcuts, stat card, modal and fields

**S · AdminCentral 277–378 · CC03**  
The local modal uses a backdrop and document Escape. The close icon lacks an explicit name. Labels and modal containment need a shared contract.

**Required result.** Bind the title and labels. Tab through a dirty form and return to its opener. Copy only the visible masked representation by default.

### C004 · Trial helper

**S · AdminCentral 379–393 · CC12**  
getTrialInfo derives state from local time and assignments.

**Required result.** Use authoritative effective dates and profile. Test missing start, expiry boundary and revoked grant.

### C005 · Dashboard metrics, charts, recent customers and logs

**M · AdminCentral 394–566 · CC06**  
Metrics and charts precede work. 407 and 4776 omit acknowledged cases counted at 2232. A fee sum is labelled revenue.

**Required result.** Show one actionable list first. Acknowledged must add one to both badges. Reconcile amounts by currency.

### C006 · Companies directory, filters and limits

**M · AdminCentral 567–630 · CC07**  
The directory uses lodging language even for the Bar fixture. The narrow inner table exceeds available space.

**Required result.** Default to name, product, reason and last evidence. A narrow row must open without horizontal scrolling.

### C007 · User list and PWA selection

**L · AdminCentral 631–667 · CC09**  
The PWA loader 640–666 shares state but has no wired opener in this Companies view. Prevent late writes if restored.

**Required result.** Clear draft and selected ID on switch. Delay A until B and prove B never shows A users.

### C008 · Select and refresh detail

**M · AdminCentral 668–703 · CC07**  
Delayed A stats overwrite B values under B name. No evidence of a wrong-target write in this test.

**Required result.** Key state and response by scope and sequence. Assert at every render, including pending and error frames.

### C009 · Filter, count and sort attention

**S · AdminCentral 704–756 · CC07**  
Usage, plan and trial filters share a flat list. Counts can describe an assessed subset.

**Required result.** Add numerator, denominator and unknown. Test page 2, clear filters and Archive without losing scroll.

### C010 · Open mobile-access editor

**L · AdminCentral 757–763 · CC09**  
openPwaManager is declared at 757. No reference calls it in this component.

**Required result.** Confirm target, role and current effective state. A user removed during the edit must block save.

### C011 · Archive and restore

**S · AdminCentral 764–798 · CC07**  
The code already captures lifecycleOperationId and reason. Only explicit false is rejected in this branch.

**Required result.** Keep that ID through retry. Validate receipt. Require preview and revision. Test archive versus simultaneous restore.

### C012 · Repair duplicate event bookings

**S · AdminCentral 799–827 · CC07**  
An event-specific maintenance operation appears in the generic company surface.

**Required result.** Remove from Bar. Move eligible products to a reviewed repair preview with sample IDs, counts and result history.

### C013 · Upgrade mail and WhatsApp handoff

**S · AdminCentral 828–899 · CC10**  
Two functions launch external handlers from the company context.

**Required result.** Use reviewable drafts and copy. Show opened separately from sent, never auto-send or infer delivery.

### C014 · PIN and password reset

**R · AdminCentral 900–993 · CC09**  
Reset staff PIN has a live control at 1428. The separate password modal lacks an opener. Its dormant code 972–979 would choose the first admin returned.

**Required result.** Select user by ID within scope. Require fresh verification and clear inputs on cancel, expiry, switch and failure.

### C015 · Apply PWA access

**L · AdminCentral 994–1027 · CC09**  
PWA save is inside the dormant PWA editor. Do not assume this route currently offers mobile access management.

**Required result.** Preview effective permission delta. Confirm only after acknowledged result. Preserve local device authority distinctions.

### C016 · Company list, exports, menu and detail presentation

**M · AdminCentral 1028–1386 · CC07**  
1304–1349 includes lodge statistics. Open Tickets is mapped to maintenance in the company statistics projection. Detail competes with the table for width.

**Required result.** Give support and maintenance separate links and counts. Show a Bar configuration only for proven Bar scope. Open the full record in one place.

### C017 · Company activity subtab

**M · AdminCentral 1387–1449 · CC01**  
1437 and 1440 read activityLogs outside Companies scope. Clicking Activity renders the section error boundary.

**Required result.** Fetch a scoped timeline by company ID. Verify empty, long, failed and switched records without boundary.

### C018 · Company action dialogs

**R · AdminCentral 1450–1788 · CC09**  
Confirmation, targeted user requests and recovery actions live alongside the company list.

**Required result.** Render each drawer from an immutable intent. Backdrop never commits. Verify reason, expiry and correct displayed target.

### C019 · Upgrade parser and old feature screen

**L · AdminCentral 1789–2020 · CC12**  
FeatureFlags is defined but absent from current section routing. Its raw feature operations overlap commercial overrides.

**Required result.** Prove import and call reachability before retiring. Do not reconnect raw feature toggles as a second commercial editor.

### C020 · Broadcast list, create, toggle and delete

**M · AdminCentral 2021–2164 · CC17**  
2035–2068 split the write paths. Clicking the trash icon only updates state. confirmDeleteBroadcast is never bound to a rendered dialog.

**Required result.** Add audience preview, schedule zone, server state and receipts. Expired and disabled must differ. Archive with history.

### C021 · Support inbox, filter, sort and export

**M · AdminCentral 2165–2192 · CC10**  
Open includes acknowledged. A status filter and priority compete with a dense table. Delete is a prominent per-row action.

**Required result.** Make row open primary. Expose queue owner, age and last writer. Use the same predicate as Today.

### C022 · Ticket reply, status and delete

**S · AdminCentral 2193–2224 · CC10**  
A nonempty reply falls through to a status-only update if the message method is absent. The sender does not pass an operation ID here.

**Required result.** Block unavailable reply. A reply plus transition must yield one message and one event after a dropped response.

### C023 · Ticket dialog and conversation

**M · AdminCentral 2225–2479 · CC10**  
The conversation is a modal over a list. The customer identity is secondary and the workflow has no persistent troubleshooting context.

**Required result.** Open case in context with evidence and clearly separate internal note and client reply. Keep focus and draft on failed save.

### C024 · Activity Log, summary, filters and exports

**M · AdminCentral 2480–2651 · CC23**  
2493 filters rows by tenant but 2494 omits that summary filter. 2507–2516 searches one page and the pager controls are absent. The row-100 fixture did not appear.

**Required result.** One scoped timeline with source and operation links. Verify summary and export at a fixed filter watermark.

### C025 · Mail configuration, save and test

**M · AdminCentral 2652–2819 · CC17**  
There are separate save and test calls. Six of seven fields lacked a label association in the fixture.

**Required result.** Separate saved configuration from draft test. Accessible labels, masked secret state and explicit recipient confirmation.

### C026 · Invoice preview, print and document actions

**S · AdminCentral 2820–2941 · CC15**  
A separate preview component formats billing content next to legacy invoice state.

**Required result.** Use one immutable invoice projection for preview and export. Check totals, currency, long names, page break and cancellation.

### C027 · Bookkeeping load and invoice filters

**S · AdminCentral 2942–3020 · CC15**  
2986–2988 use commercial invoices, billing summary and admin expenses. These differ from Client360 booking invoices.

**Required result.** Label the book explicitly. Page and export against matching scope. Losing expenses must leave invoices usable.

### C028 · Generate commercial invoice

**R · AdminCentral 3021–3039 · CC15**  
3027 creates a fresh UUID on submit. 3029 infers product from company classification. An absent result passes the negative-only check.

**Required result.** Select the commercial assignment. Freeze the preview and key. Repeat after a lost reply and require one posted invoice.

### C029 · Invoice edit, collect payment and delete

**R · AdminCentral 3040–3092 · CC15**  
Immutable edit and delete callbacks coexist with payment. 3063 converts input with Number. 3069 creates a new key per submit.

**Required result.** Retire unreachable mutations after reference checks. Parse exact currency scale and reconcile key before retry. Race two allocations.

### C030 · Send invoice and calculate headline figures

**S · AdminCentral 3093–3113 · CC15**  
3098 starts email separately. 3109 uses UTC month text. A due balance and posting status are separate concepts.

**Required result.** Preview exact snapshot and recipient. Deduplicate dispatch. Use selected accounting period and prevent currency mixing.

### C031 · Expense creation, deletion and update

**R · AdminCentral 3114–3146 · CC15**  
Separate save handlers mutate expense data. Admin expenses have a different source from commercial payments.

**Required result.** Validate value, period, category and revision. Require correction history. Test failed save and stale edit.

### C032 · Invoices, Expenses and Reports tabs

**M · AdminCentral 3147–3662 · CC15**  
Finance Office nests two navigation tiers. Expense and invoice reporting sit alongside unrelated booking figures.

**Required result.** Use a commercial ledger with Invoice, Cost and Summary views. Crossfoot each currency and show period and completeness.

### C033 · Sidebar, section buttons and hub tabs

**S · AdminCentral 3663–3808 · CC03**  
Eleven destinations in five groups. Several hubs copy initialTab into local state on mount.

**Required result.** Store one route. Verify an alias change within the mounted hub and restore original filters on Back.

### C034 · Implementation target and add-on tools

**M · AdminCentral 3809–3844 · CC22**  
The text contains internal build instructions. Only Website, Payment Links Readiness and Gateway tabs are mounted. The explicit company choice is worth keeping.

**Required result.** Replace with capability-filtered setup tasks. Include product, owner, missing evidence and a useful empty state.

### C035 · Admin Tools and Finance Office containers

**S · AdminCentral 3845–3884 · CC03**  
Search, bulk actions and reset share a tab row. Finance opens Accounting by local state.

**Required result.** Move global search to header. Move reset to restricted maintenance. Honour deep links into each ledger.

### C036 · Select test company, fetch history and change test mode

**R · AdminCentral 3885–3957 · CC24**  
3912–3913 swallow feature and audit failures as empty. A phrase alone cannot verify target identity.

**Required result.** Fail closed on either unknown. Bind the verified disposable environment and require separate authorisation for enabling mode.

### C037 · Preview and run test reset

**R · AdminCentral 3958–4221 · CC24**  
Preview and execution pass separate mutable parameters. The visible submit payload has no snapshot token or stable intent ID.

**Required result.** Freeze input and issue a server preview reference. Invalidate on edit. Test changed counts, expired preview and duplicate submit in fixtures only.

### C038 · Lead stage menu, drawer and quick actions

**S · AdminCentral 4222–4343 · CC11**  
Drawer, list and editor provide multiple paths to change stage. The dashboard uses a different status vocabulary.

**Required result.** One transition service. Preview consequences, record reason for loss and never imply an external message was sent.

### C039 · Marketing list, filters, pipeline, stage and CRM save

**M · AdminCentral 4344–4643 · CC11**  
A failed getMarketingLeads call hits undeclared AlertCircle at 4436. Dropped records are filtered out at load.

**Required result.** Import icon. Render retry with retained filters. Offer explicit history. Exercise each stage and a rejected write.

### C040 · Shell, navigation and keyboard commands

**M · AdminCentral 4644–4682 · CC03**  
A client overlay wins over section changes. Ctrl+K and Licensing failed to replace an open profile.

**Required result.** Drive content and active navigation from the same route. Escape closes only the top layer. Test Back after keyboard open.

### C041 · Parallel loads and refresh

**M · AdminCentral 4683–4711 · CC04**  
A failed licence refresh can erase valid data and produce zero values next to Live.

**Required result.** Keep last known scoped results with timestamp. Unknown on first failure. Retry one source.

### C042 · Unlock and expiry

**S · AdminCentral 4712–4746 · CC02**  
The status check polls at 30 seconds. A displayed unlock may be older than the gate.

**Required result.** Clear sensitive form values at authority change. Recheck in main at execution. Return to preview on expiry.

### C043 · Connection and badges

**M · AdminCentral 4747–4779 · CC04**  
A second directory fetch acts as a health ping every 120 seconds. Success does not describe finance or sync.

**Required result.** Reuse validated responses. Report per-source state. No background tenant enumeration for a dot.

### C044 · Header, sign-out, alias routes and profile precedence

**M · AdminCentral 4780–4928 · CC03**  
Switch workspace and Sign out use the same logout path. A single profile slot masks selected content.

**Required result.** Offer one honest exit or implement an actual picker after clearing the session. Verify every alias from an open profile.

## MasterSetup

### C045 · Master setup, existence check and create

**R · MasterSetup 1–176 · CC02**  
App.jsx 1979 mounts this separate setup route. admin.js 95–116 reads a count before insert. An offline check can return false.

**Required result.** Use explicit unknown and a server-serialised bootstrap. Reject a concurrent second first user and preserve login recovery.

## AdminToday

### C046 · Expand six task types and reload

**M · AdminToday 1–184 · CC06**  
47 accepts a failed response. Synthetic failure displayed six zeros. 58 uses dollars and the attention sum excludes expiring trials.

**Required result.** Label inclusion rules. Link each row to its object. Failed results never show all clear.

## ExecutiveCockpit

### C047 · Executive totals, trial, plan, pipeline and device cards

**S · ExecutiveCockpit 1–310 · CC06**  
67–70 fetch additional sources. Rolling paid invoices, lead status and annualised values differ from dashboard definitions.

**Required result.** Move to portfolio summary. Source each figure from the metric dictionary with denominator, window and link.

## GlobalSearch

### C048 · Search, grouping and activation

**M · GlobalSearch 1–138 · CC05**  
49–52 ignores failed envelopes. 118–128 uses pointer result rows. A ticket opened the customer overview.

**Required result.** Route by typed record and ID. Test mouse, keyboard, empty, stale, denied and unavailable.

## Client360

### C049 · Profile header, overview, badges and risks

**S · Client360 1–209 · CC07**  
69–80 requests wide datasets then filters. 97 selects an active row. Missing totals can look like valid zeros.

**Required result.** Load one scoped summary. Show selected commercial identity and evidence time. Require explicit choice when ambiguous.

### C050 · Invoices, cases, devices and activity tabs

**M · Client360 210–383 · CC08**  
One general profile covers all products. 275 and 301 limit visible invoices and tickets. The current invoice source is bookings.

**Required result.** Add typed View all links, separate billing from customer operations and present Bar-specific evidence with coverage gaps.

## LicensingWorkbench

### C051 · Offer, product, profile, assignment, expiry and feature helpers

**S · LicensingWorkbench 1–244 · CC12**  
85–112 conservatively exclude Bar-only offers without a persisted Bar profile. Assignment selection has its own product key and date handling.

**Required result.** Keep the conservative rule. Share effective projection. Test missing profile, legacy package and two product families.

### C052 · Plans catalogue

**M · LicensingWorkbench 245–309 · CC12**  
Plans precede the daily task. Included features are sliced at eight. The earlier fixture page was 2,307 px high.

**Required result.** Make comparison secondary. Show differences, price basis, eligibility and all included items on demand.

### C053 · Find, create and edit assignments

**M · LicensingWorkbench 310–435 · CC12**  
A create editor is shown alongside the directory before target selection. The fixture exposed ten fields without programmatically associated labels.

**Required result.** Start on assignments. Select target then open one labelled editor with current and proposed states.

### C054 · Assignment submission and blocker paths

**S · LicensingWorkbench 436–535 · CC12**  
449 and 488 issue the same mutation from two paths. User-limit failures trigger more reads.

**Required result.** Build one validated request. Show preview, affected users and add-on delta. Preserve draft if blocked.

### C055 · Remediation and add-on selection

**R · LicensingWorkbench 536–853 · CC12**  
543 changes commercial users. 595 examines the richest sibling assignment.

**Required result.** Restrict to an explicit product and revision. Never inherit sibling access implicitly. Preview removals and guard last administrator.

### C056 · Legacy override desk

**L · LicensingWorkbench 854–1124 · CC12**  
LegacyOverrideDesk contains raw set and clear operations. Mounted tabs route to OverrideDesk.

**Required result.** Exclude from new navigation. Verify reachability and preserve other legitimate raw feature callers before removal.

### C057 · View effective grants and limits

**R · LicensingWorkbench 1125–1205 · CC12**  
1181–1205 reload on selection and derive drafts from current data. Delayed results or refetch can replace edits.

**Required result.** Guard both dimensions. Show plan, override, effective result, expiry and evidence of device application separately.

### C058 · Grant, deny, revoke or set limit

**S · LicensingWorkbench 1206–1281 · CC12**  
Expiry is based on the operator machine day. Number of a blank string can become zero. Revoke implies inheritance.

**Required result.** Reject blank. Validate zero by limit type. Show exact expiry and affected sessions in preview and re-read after.

### C059 · Client Health and renewal queues

**S · LicensingWorkbench 1282–1401 · CC12**  
1320–1359 show short samples. Upgrade filter excludes resolved alone. Unlicensed set is lodge based.

**Required result.** Link to full per-product filtered queue and apply the shared terminal predicate. Test closed upgrade and a dual-product company.

### C060 · Workbench tab selection and refresh

**M · LicensingWorkbench 1402–1460 · CC12**  
Plans, Assignments, Overrides and Health add a second level below the Licensing tabs.

**Required result.** Replace with one customer access route and contextual compare and renew links. Preserve selection after refresh.

## SubscriptionRequests

### C061 · Request queue and detail

**S · SubscriptionRequests 1–108 · CC13**  
78 always requests 50 from offset zero. 97 fetches detail separately.

**Required result.** Expose continuation. Reset on filter, retain selection by ID and test 51 and 101 rows with a late detail response.

### C062 · Quote, pro forma, review and reject

**S · SubscriptionRequests 109–144 · CC13**  
114–135 couple preparing a document to a status label and show success before reloading.

**Required result.** Require authoritative allowed transitions and explicit prepared versus delivered state. Prevent duplicate document numbers.

### C063 · Approve and activate

**R · SubscriptionRequests 145–177 · CC13**  
The exact licence check is valuable. 154 creates a new UUID on each activation attempt.

**Required result.** Preserve the check server-side and freeze the key for an approved revision. Run concurrent activation and lost-reply tests.

### C064 · Document download, detail and action controls

**S · SubscriptionRequests 178–572 · CC13**  
PDF export and document history share the request view.

**Required result.** Render from recorded snapshot. Save cancellation must have no status effect. Include document kind, number and currency.

## AccountingDashboard

### C065 · Finance source loading, tiles and period

**M · AccountingDashboard 1–137 · CC14**  
28–32 request five summaries together. Valid balances and unavailable projections require different visual treatment.

**Required result.** Separate subscription income from hospitality activity. Validate each contract and currency independently.

### C066 · Lodges reporting

**S · AccountingDashboard 138–180 · CC14**  
A cross-company financial summary table belongs to booking reporting.

**Required result.** Restrict to supported scopes and permissions. Show completeness, date window and scoped detail.

### C067 · Revenue reporting

**S · AccountingDashboard 181–228 · CC14**  
Daily revenue uses a selectable reporting window with aggregate payments.

**Required result.** Use half-open business dates. Drill through to the same included posted payments. Show gaps separately from zero days.

### C068 · Collections

**S · AccountingDashboard 229–277 · CC14**  
Outstanding booking balances share a finance area with the vendor invoice book.

**Required result.** Label customer booking balances explicitly. Avoid any path that collects against the vendor book.

### C069 · By Method

**S · AccountingDashboard 278–321 · CC14**  
Payment-method metrics sit under the same window as the daily report.

**Required result.** Reconcile totals per currency with revenue including unclassified instruments and refunds. Document exclusions.

### C070 · Overview

**M · AccountingDashboard 322–351 · CC14**  
Revenue, outstanding balances and recurring charges appear together with different definitions.

**Required result.** Show concise source cards and link each to its own period and book. Never combine unlike measures.

## Notifications

### C071 · Notification parsing, inbox, counts and cleanup

**S · Notifications 1–193 · CC16**  
84–101 fetch list and unread independently. Mark all sends null. Cleanup is a different operation.

**Required result.** Use a scoped watermark, distinguish displayed versus all and preserve newer unread events. Confirm cleanup count and retained audit.

### C072 · Rules, evaluate one or all and toggle

**S · Notifications 194–281 · CC16**  
214–227 run evaluation and upsert from one view. Rule state and resulting notifications are different facts.

**Required result.** Add dry preview, recipient scope, suppression explanation, preview age and deduplicated execution receipts.

### C073 · Event log and mark dispatched

**S · Notifications 282–348 · CC16**  
297 stores the error but Events never renders it. 302 loads rules separately. Manual dispatch acknowledgement at 308 needs a receipt.

**Required result.** Use delivery evidence for sent status. Manual acknowledgement must remain distinguishable. Reject stale selection.

### C074 · Inbox, Rules and Events tabs

**M · Notifications 349–372 · CC16**  
A second communications tab layer separates notifications from the tasks that generated them.

**Required result.** Show a delivery trail on a case. Keep rule administration in advanced settings.

## SystemHealth

### C075 · Check definitions, timeout and validation

**S · SystemHealth 1–59 · CC18**  
6–18 check full domain reads including billing and search. Empty fallback can look healthy.

**Required result.** Report unavailable, denied, degraded and healthy separately. Verify schema and freshness, avoid broad reads solely to ping.

### C076 · Run all, retry one, persist summary and show history

**S · SystemHealth 60–274 · CC18**  
78–111 have two run paths and history is a separate write. 174 shows five entries.

**Required result.** One run ID, bounded concurrency, ignore late completions. Distinguish a history-save failure from a failed check. Offer full history.

## SurfaceIntelligence

### C077 · Format and compare surfaces

**S · SurfaceIntelligence 1–102 · CC18**  
37 hides zero entries and slices five. The domain taskcenter.js 367–397 has multiple 1,000-row limits and windows.

**Required result.** Label units, window and coverage. Show known zeros, truncation, unknown and View all.

### C078 · Refresh and partial results

**S · SurfaceIntelligence 103–195 · CC18**  
112–119 handle errors and 151 shows multiple source errors together.

**Required result.** Preserve usable subsets, target individual retries and do not infer absence of activity from missing telemetry.

## Fleet

### C079 · Device drawer and device status

**S · Fleet 1–100 · CC19**  
Device information lives apart from profile, reports and queues.

**Required result.** One stable device destination with version, heartbeat, last applied sync, failed work and evidence source.

### C080 · Fleet overview and company drill-through

**M · Fleet 101–187 · CC01**  
121 groups by display name. 157 references companies and onOpenCompany outside scope and uses the first device fallback. Clicking the second customer raised an error.

**Required result.** Group by immutable target, pass the callback to OverviewTab and test same-name customers with different IDs.

### C081 · Devices and sync queue

**S · Fleet 188–275 · CC19**  
197 uses a different source from the overview. Queue count alone cannot identify financial failure or sync freshness.

**Required result.** Show failed versus pending, oldest age and last acknowledgement. No automatic retries of client financial work.

### C082 · Push notice confirmation

**M · Fleet 276–303 · CC01**  
299 references confirmPush and pushForm outside scope. The component hits an error before interaction.

**Required result.** Keep confirmation in PushTab and freeze version and audience. Use a mocked bridge to verify cancel and duplicate confirm.

### C083 · Fleet tab navigation and drawer lifetime

**S · Fleet 304–330 · CC19**  
Confirmation state is owned by the parent but the child consumes no props for it.

**Required result.** Remove obsolete parent state after CC01. Retain selection by device ID. Close the drawer if scope changes.

## Releases

### C084 · Feature schedule, filters and expire overdue

**S · Releases 1–169 · CC20**  
78–91 fetch schedules and initiate expiry. Scheduled features and binaries are different workflows.

**Required result.** Preview affected grants, products and expiry time. Validate with authority then record count and exceptions.

### C085 · Version list, discovery and manual creation

**S · Releases 170–262 · CC20**  
193 uses request sequencing. Discovery failure can retain previous state. 227 creates a version.

**Required result.** Reuse sequencing. Show stale discovery timestamp and release identity. Prevent parallel creation of the same release.

### C086 · Action, rollout, pause and history

**S · Releases 263–311 · CC20**  
269 uses applyReleaseAction. 290 and 300 also contain updateRelease paths. 309 fetches history.

**Required result.** Trace live handlers before retiring old paths. Bind product, revision, artifact fingerprint and revisioned history.

### C087 · Approval UI and audit presentation

**R · Releases 312–541 · CC20**  
482 and 487 default a falsy percentage to ten. 491 constructs an ID with current time on confirm.

**Required result.** Reject invalid percentages. Preserve intent across timeout and display artifact approval separately from deployment.

## StarterRecoveryWorkspace

### C088 · List, begin and select package

**M · StarterRecoveryWorkspace 1–80 · CC21**  
This is a disposable Starter recovery lodge. Initial refresh rejection is swallowed at 44.

**Required result.** Name the supported product. Show failed list with retry. Never imply this recovers a local Bar Main Server.

### C089 · Validate, stage, seal and preview

**S · StarterRecoveryWorkspace 81–99 · CC21**  
86–90 are ordered asynchronous operations. Later failure can follow a successful stage.

**Required result.** Resume from authoritative progress. Reject changed package. Require integrity evidence and warnings before approval.

### C090 · Approve, execute, verify, discard and resume

**R · StarterRecoveryWorkspace 100–197 · CC21**  
101–139 pass an operation ID. The UI includes a consistency warning and a discard path.

**Required result.** Preserve that ID through restart. Separate approval and verification. Test lost response, source unchanged and failed verification.

## EnterpriseWorkflowWorkspace

### C091 · Website Build and Payment Links Readiness drafts

**R · EnterpriseWorkflowWorkspace 1–91 · CC22**  
6–23 local storage key uses workflow and lodge. 54 loads the setup record. 89 computes launch blockers.

**Required result.** Bind operator and product too. No confidential notes in generic storage. Test target change with unsaved checklist.

### C092 · Checklist changes, owner, date, notes and save

**R · EnterpriseWorkflowWorkspace 92–252 · CC22**  
108 and 113 upsert the record and append an event separately.

**Required result.** Use one versioned operation with audit. Reopen and compare. A partially successful save must not silently repeat.

## PaymentGatewayConfig

### C093 · Configuration and dashboard loads

**R · PaymentGatewayConfig 1–95 · CC22**  
66–67 share a Promise.all. Empty arrays and failed wrappers need distinct handling. 202 slices recent transactions.

**Required result.** Separate reads, redact secret state, label date and currency. Test slow customer A after B.

### C094 · Provider form, save and verification

**R · PaymentGatewayConfig 96–157 · CC22**  
125 sends lodgeId. 144 signature verification has no target argument through the current preload.

**Required result.** Require server-bound target for checks or disable in CC. Do not infer a successful customer configuration from a generic test.

### C095 · Payment overview, errors and edit UI

**S · PaymentGatewayConfig 158–322 · CC22**  
This shared view has its own visual treatment, raw failure strings and provider controls.

**Required result.** Use the CC layout adapter, sanitise error wording, show partial states and preserve non-CC callers.

## BulkActions

### C096 · Entity, list load and select

**S · BulkActions 1–53 · CC23**  
Ticket status and lead stage use different field names. 51 selects all loaded rows.

**Required result.** Freeze IDs and revisions. Show selected count and exclusions. Clear selection on entity or filter change.

### C097 · Bulk change, delete and notify

**M · BulkActions 54–252 · CC23**  
A negative bulk response was erased. 66–67 sets the result then reloads. 38 clears it and the result region depends on a nonempty selection.

**Required result.** Validate each item. Isolate delete. Create one batch receipt with per-row outcomes and retry unresolved only.

## shared/DarkConfirmDialog

### C098 · Confirmation component

**S · DarkConfirmDialog 1–85 · CC03**  
Escape and initial focus exist. Focus containment and return must work across nested dialogs.

**Required result.** Use an accessible dialog stack. Test backdrops, pending requests and restored invoker.

## shared/Toast

### C099 · Toast feedback

**S · Toast 1–113 · CC03**  
Several screens use transient notices alongside inline errors.

**Required result.** Keep actionable failures inline, deduplicate toasts and use one polite success announcement.

## utils/adminApi

### C100 · Feature detection and bridge calls

**S · adminApi 1–29 · CC04**  
Unavailable helper returns an envelope. Callers do not all interpret envelopes the same way.

**Required result.** Centralise per-method decoding. Distinguish missing method from empty result.

## utils/adminExport

### C101 · Spreadsheet and PDF helper calls

**S · adminExport 1–37 · CC23**  
Export utility accepts renderer-projected rows and columns.

**Required result.** Use approved projections, scope and totals. Test save cancellation, text that resembles a formula and no secrets.
