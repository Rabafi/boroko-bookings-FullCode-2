# Command Central implementation chapter

**14 December 2026 · CC00–CC25 · Audit and instructions for the implementing model.** This extends the active Version 2 plan. It is one workstream with its own identifiers. The copy in the full plan and the extracted chapter describe the same tickets. Execute once. Read [page findings](Pages.md), [functional index](Functions.csv), [IPC map](Bridge.csv), [interaction specification](UX.md), [worklist](WORKLIST.csv), [proposed cases](Acceptance.csv) and [verification notes](Verification.md) together.

## Decide what to tackle first

**Preserve the active Bar release hold and existing priorities.** Continue verified Bar work where it stands. If assigned Command Central, enter here at CC00. Do not restart the Bar programme or turn this into a till or Restaurant redesign. Internal administration has its own qualification. Any dependency that changes shared auth, money, setup, recovery or sync must pass both affected tracks.

| Order within Command Central | Deliverable | Gate to move on |
|---|---|---|
| 1 · CC00, CC04, CC01, CC02 | Reproduce, guard response identity, clear the four broken paths and protect high-risk work | Synthetic incident suite, current actor and no stale-target frame. Keep real privileged writes disabled until their own controls pass. |
| 2 · CC07, CC09, CC10, CC14, CC15, CC23 | Correct target, authority and data meaning in the existing UI | No first-admin ambiguity, wrong book, hidden failed write or duplicate receipt |
| 3 · CC12, CC13, CC20, CC21, CC22, CC24 | Preserve high-risk commercial and platform boundaries | Per-action receipt, scope, expiry and restart evidence, or a visibly unavailable action |
| 4 · CC03, CC05, CC06, CC08 | Move daily work into the new shell, record search, queue and authorised customer evidence | Keyboard, narrow layout, navigation and offline data separation. Re-run the preceding proof on migrated components. |
| 5 · CC11, CC16–CC19 | Improve follow-ups, communications and diagnostics | One case per cause, reliable delivery semantics, observed coverage and no hidden network dependency |
| 6 · CC25 | Controlled internal release and rollback rehearsal | All applicable gates have evidence. This plan gives no approval to deploy. |

A P0 is a hold on the affected capability pending implementation or proof. It does not assert that an actual loss occurred or that every item blocks disconnected Bar trading. P1 covers usability and operational improvements before wider use. Sizes S, M and L mean a contained patch, several cooperating modules or a cross-surface contract change. Keep each merge independently reversible. All estimates are relative. The repository tracker takes priority over any snapshot in a ZIP for status.

## Contracts shared by every card

### Boundary and mandatory checks

- Tills, local Main Server, local owner operations, add-on activation under valid grants, backups, recovery and reporting from approved stored data must run disconnected. Only the existing optional Cloud Sync path may contact the internet on behalf of local Bar. No CC login, external heartbeat, automatic support upload, update check or AI request may become a prerequisite.
- Today's Command Central master desktop uses hosted authorities for current central information and remote changes. It cannot know about unsent trading, promise delivery to a disconnected business or safely finalise an unauthorised remote write offline. Offer permitted local review of already available evidence and nonsecret drafts. For central operations requiring fresh state, show what is missing and retain the draft. Do not add an offline privileged replay queue. Never infer consent to collect new data from the existence of a backup.
- Treat central master administration, tenant roles, customer support grants and local ownership as different checks. Use an explicit audited permission for aggregate business information, a case-bound, purpose-limited grant for sensitive drill-down, and a separate current permission and review for writes. Apply expiry and revocation before reading as well as before acting. Show only approved fields. No silent impersonation, unrestricted file access, credential disclosure, shared admin identity or bypass of the local authority.
- Use the main-process gate and trusted backend for all decisions. Define capability checks using the actual registry. Do not mint access by inventing renderer flags. Never put service credentials in the UI. A company label, selected tab or hidden button cannot prove authority.

### Read algorithm

Create a coordinator beside the existing renderer utilities, a scoped controller per panel and separate decoders per method. This is pseudocode. Preserve the checked-out bridge signatures for legacy consumers.

```text
key = canonical(sessionGeneration, actorId, permissionRevision, companyId,
                productId, installationId, recordType, recordId, filters, page)
on navigate or close
  invalidate current sequence immediately and cancel supported reads
  detach sensitive state and obsolete row actions synchronously
on render
  expose a saved value only when saved.key == key and access still holds
on load
  request = {key, sequence: nextSequence(), visibility: currentPermissions}
  dispatch(start(request))
  await the current authorised read or identical in-flight request
  decode the method's exact success shape, identity, completeness and evidence time
  if request is still current dispatch(success(request, value))
on error
  if request is still current dispatch(failure(request, safeCode))
on finally
  end loading only for this exact request
on shutdown or authority loss
  purge sensitive state, drafts and entries for the superseded actor
```

Compare key **and** sequence for A → B → A. Recheck in the reducer, including errors and loading transitions. Do not rely on abort alone for Electron. Use separate versions for list, current record and dialog. Treat new data for the same dirty form as a conflict. Never overwrite the operator's draft silently. Reject unknown wrappers and unexpected rows. A valid empty dataset can have a zero count. A failed read cannot. Clear data on denial even if a cache exists.

### High-risk operation algorithm

1. Before changes, write a contract table per method with current renderer caller, preload signature, desktop IPC types, main handler, domain and actual database authority. Start with Bridge.csv. Mark compatible wrappers and older supported clients. For a changed signature add a versioned route or optional validated migration adapter. Do not overload a non-targeted API with extra arguments that are ignored.
2. Create a validated preview with target IDs, source revision, effect summary, reason, expiry, conflicts and expected receipt. Bind UI and target to the preview. Never resolve a company by name or current list position at confirm. The logged-in actor and capability come from trusted state.
3. Create one stable operation ID in the trusted command path for the frozen intent before the first write. Persist a minimal scoped lookup record for resumable commands, using an approved protected store, with canonical payload digest, actor, target, revision, command type and state. No passwords, customer message bodies or service keys in a generic log. Reuse supported IDs in existing contracts. Credential resets use a receipt lookup with no credential persistence. A changed payload needs a fresh reviewed intent only after previous ambiguity is resolved.
4. In the authority transaction recheck current actor, product, ownership and permissions. Reserve the existing idempotency namespace atomically. Replays with matching digest return the authorised original receipt without repeating effects, even if the revision advanced because of that success. Reject a different digest. For new work lock affected rows in deterministic order, revalidate state and expected revision, apply the permitted transition and write financial delta where applicable, audit and receipt together. Commit once. No direct renderer financial writes. Do not add a second ledger or replace existing replay semantics.
5. Distinguish confirmed, refused, conflict, unknown and confirmed with refresh pending. On timeout, crash or uncertain response keep the ID, offer Check outcome, query the receipt under current authority and retry only an identical idempotent operation when supported. Do not silently resend external communications or ambiguous irreversible changes. An older service without a reliable way to reconcile requires investigation with the reference. Keep evidence until resolved.
6. For post-commit delivery use an existing durable outbox where available, with stable per-destination keys. Never claim acceptance means delivered, local application, read, or verified installation. On client-only refresh failure keep the successful receipt pinned. On refusal keep safe form values and the exact route. Explicitly re-review after reauthentication.
7. For an RPC gap first inspect latest applied definitions, overloads, grants, RLS and wrappers in a permitted isolated database. Add forward-only compatible migrations to the correct authority. Keep hosted SQL and local service migrations independent. Verify anonymous, wrong actor, wrong company, stale role, duplicate operation, changed payload, lost response and concurrent writes. Record exact upgrade order, previous-client support and rollback. Never change a historical migration or assume the latest file is deployed.

## Implementation cards

The C identifiers refer to actions in Pages.md. Each card includes two named test specifications plus the per-action checks in Actions.csv. All tests below are required future evidence. No proposed case is a test result.

### CC00 · Reproduce the current checkout and pin the scope

**P0 · S · low** · Prerequisites Start · C001–C101 baseline

1. Read READ-FIRST and this chapter together. Preserve the active Bar tracker and any fixes already present. Record HEAD, uncommitted state, latest local and hosted migration names separately and Node version. Compare Source.csv before applying any line anchors. Resolve drift by symbol and running the relevant counterexample.
2. Trace App.jsx 1904–1916 and 1979, AdminCentral 3663–3884 and 4908–4918. Produce a route manifest with legacy alias, selected tab, record type, required capability, source, allowed actions and return target. Check the bridge against preload, main and database exports, including aliases and computed keys. Classify every legacy component before deleting anything.
3. Run the three isolated renderer diagnostics described in Verification. Convert the failing cases to assertions using current repository tooling and inventoried channels. Mock reads, reject unlisted writes and block network. Record existing red checks separately. Do not point a script at configured Supabase, an installed customer profile or an updater.
4. Read the real package commands before testing. Keep feature-gated patches small and protect working behaviour. Link every change to a C action and the cases below. No deployment, live testing, campaign, release or customer operation is authorised here.

- **CC00-A** Change one tracked source in a disposable copy. The comparison reports its name and requires a new baseline. Check all eleven menu entries and aliases resolve to an owner.
- **CC00-B** Run the baseline from a clean synthetic profile with all outbound requests blocked. Produce named failures, recorded test environment and fixture ID. No production credentials or real mutations.

### CC01 · Stop the four confirmed screen failures

**P0 · S · medium** · Prerequisites CC00 · C017 C080 C082

1. In Fleet.jsx pass `onOpenCompany` and the permitted company index from Fleet into OverviewTab. Group via Map keyed by the complete lodge ID, never label, prefix or first device. For each group resolve that ID alone. Unknown IDs have a disabled link with an explanation. Replace clickable span with a named button.
2. Move confirmation state into PushTab. Delete unused parent state. Use a nullable frozen draft of the trimmed version, message and exact reviewed audience. Set dialog open from its presence. Remove both `pushForm.version` and out-of-scope setter references. Close on cancel, guard pending synchronously and validate a positive receipt. Keep real fleet sends disabled until CC19.
3. In AdminCentral Companies replace the free activityLogs reference with a scoped query on the selected ID and activity tab. Verify the main filter contract. Cancel on close and ignore stale callbacks via CC04. Do not derive a customer's history from the latest 200 fleet events. Meanwhile route to scoped Activity if the projection is missing.
4. Import the existing AlertCircle from lucide-react in AdminCentral for Leads. Preserve error text and retry and isolate the failure to the tab. Add a render test for every non-default tab and a named event test for each cross-component click. Compare with the four Rendered captures.

- **CC01-A** Two companies called River have different device IDs. Both links open their own records, Company Activity handles empty and failed reads, and no section boundary or uncaught event fires.
- **CC01-B** Push opens without globals. Cancel calls zero adapters, a double confirm calls one fake adapter with the reviewed version. Make Leads reject and then recover while its filters persist.

### CC02 · Make identity, authority and intent explicit

**P0 · L · high** · Prerequisites CC00 · C042 C045

1. Trace Login.jsx 118–123, 232–234, 283 and 719–740. Preserve the local Bar login branch. In main 5341–5394 keep explicit business and verified master destinations mutually exclusive. Confirm selecting the wrong role cannot restore a previous master scope. At App.jsx 1904–1916 verify the authenticated master shell. Exercise a dual-membership account, cancelled chooser, expired session, lockout and logout with back navigation. A local Bar sign-in must never make the master lookup. Inspect MasterSetup 18–44, admin.js 95–116 and main 6388. Replace boolean existence ambiguity with a versioned status of present, available or unknown. Error and offline are unknown. Route existing users to sign-in. Only a provisioned bootstrap path may initialise. Serialise existence, authorisation, insertion and audit at the trusted authority under a single lock with a provisioning invariant. Preserve existing masters. Do not rely on a client count.
2. Inventory each Bridge.csv method for privileged versus ordinary callers. Enforce actor from current session, capability and exact company, product, outlet and record ownership at main and the authoritative service. Split shared adapters where required. Never accept actor or access scope based on form fields. Maintain existing master-only boundary. Apply the current capability registry before proposing any new role.
3. Keep the actor-bound gate in commandCentralAuthorization.js. Existing defaults are ten minutes of elevation and four hours for the master session. Clear elevation, sensitive drafts, cached scope and active work on session change. Show remaining time. Recheck at execution and after any asynchronous prompt. On expiry re-verify and show a fresh review. Never auto-submit.
4. Use the operation contract below for every risky write. Include action, record, before/after projection, reason, source case, actor, revision and receipt in authoritative history. Record denied attempts through the existing restricted audit route with safe metadata. Never log credentials, raw financial evidence or complete customer payloads.

- **CC02-A** Two synthetic authorised bootstrap attempts race. Exactly one initialisation occurs. Unavailable checks leave setup closed with a retry and a working login path.
- **CC02-B** Expire the unlock during review, switch operator and revoke target access. Each attempt must refuse without any mutation or leaked cached view. Fresh verification still requires review.

### CC03 · Replace nested hubs with one reliable navigation model

**P1 · L · medium** · Prerequisites CC01 CC02 CC04 · C003 C033 C035 C040 C044 C098 C099

1. Create a small `components/command-central` module at the existing renderer root. Introduce a pure route reducer with `area, view, target, recordType, recordId, filters, cursor, origin, focusKey` and a bounded in-memory back stack. Keep App.jsx entry and AuthContext. Do not create another login or a global browser router. Never persist contact or query text in URLs.
2. Map the eleven entries using the UX table. Read the route once. Make hub tabs controlled and remove initialTab copies and independent viewClient360 precedence. Map `window.__adminNavigate` through the same allowlisted reducer while callers migrate. Handle legacy aliases, same-hub changes, permission loss and unknown destinations. Clear the stack on sign-out.
3. Build named shell primitives for toolbar, context strip, list, detail, tabs, evidence, empty state, action review and receipt. Wrap existing working forms first. Replace one hub per patch. Start with the failure states and keyboard path before restyling tables. Keep styling scoped and shared components compatible.
4. Add command search above every detail. Ctrl+K must open it over the current record. Restore focus, filters, scroll and draft on Back. Ignore shortcuts during composition and form input except explicit safe actions. Keep one exit when both header actions call logout. Gate dirty navigation.

- **CC03-A** From page 3 of filtered customers open profile, case, search and another record. Back returns through exactly those states, including focus. Clicking Licensing from profile changes the screen on first activation.
- **CC03-B** At 1024×640, 1366×768, 1920×1080 and 200% zoom, finish a keyboard-only case review, open and cancel verification and return to the opener with no hidden primary action.

### CC04 · Prevent stale customer data and false success

**P0 · M · high** · Prerequisites CC00 · C041 C043 C100

1. Implement a method-specific decoder next to utils/adminApi.js. Check transport rejection, unavailable method, explicit error, ok false, success false, then required container, row identity, types and scope. Allow a native empty array only where documented. Map valid empty and failed distinctly. Add a decoder fixture for each nonuniform command. Keep current external contracts behind adapters until older callers migrate.
2. Implement `useScopedRead` using the read algorithm below. Give company stats, users, licence overrides, request detail, audit, health history, search, payment setup, recovery and release history independent request sequences. Do not write errors, clear loading or apply defaults from old requests. Guard synchronous render before effects run.
3. Replace loadAll array resets at AdminCentral 4683–4705 and the second directory ping 4747–4769. Reuse one in-flight read per full key. Use actual successful reads for freshness. Pause hidden polling, deduplicate refresh, invalidate only affected scopes after confirmed writes and retain allowed last-known results for the same key. Suppress retries for denied and malformed requests.
4. Fix main handlers that turn failure into success, starting with globalSearch at 6765 and taskcenter.js 14–37. Preserve error category without raw stack traces. A dependent amount, enablement or all-clear is unknown until a validated response covers the requested window. Reconcile confirmed writes separately from refresh failure.

- **CC04-A** Delay A, select B, resolve B, resolve A, then fail an older A refresh. Assert the entire state after each event, including loading, error, role options and action target. Repeat A to B to A and on sign-out.
- **CC04-B** Begin with nine valid licences. Reject next refresh. Display nine as last known with evidence time, or unavailable if access was lost. No zero, no healthy badge, no second full ping and no failure of unrelated tabs.

### CC05 · Search directly into the right work

**P1 · M · medium** · Prerequisites CC03 CC04 · C048

1. Use GlobalSearch 43–128 and taskcenter.js globalSearch. Inspect the actual SQL response for each result kind and register a typed adapter. Carry full company ID, product, entity type and immutable entity ID, supported aliases and permitted summary. If ambiguous require selection. Never guess IDs from a display title.
2. On input clear obsolete highlights. Submit on Enter, optionally debounce authorised suggest reads by 250 ms. Ignore late responses. Separate exact ID matches, companies, tickets, commercial invoices, booking invoices, leads and devices. Show truncation and a scoped next page. Do not index restricted details.
3. Use a named combobox and keyboard list or semantic linked results. Arrow keys select, Enter opens, Escape returns. Resolve the record again under its authority before rendering actions. If missing or denied give a safe recovery message and preserve the query. No automatic company fallback when a ticket ID exists.

- **CC05-A** Press Ctrl+K in Client360, search a synthetic ticket ID and press Enter. The exact thread, product and linked client appear. Back restores the same profile and tab.
- **CC05-B** Respond to two queries out of order and return ok false with empty results. No stale match, false no-results, cross-company reveal or dead keyboard target.

### CC06 · Put a ranked, explainable work list first

**P1 · L · medium** · Prerequisites CC03 CC04 CC05 · C002 C005 C046 C047

1. Consolidate Dashboard, AdminToday and ExecutiveCockpit. Keep the existing task types with explicit applicability. Convert condition records into `{scope, kind, sourceId, firstSeen, lastEvidence, severity, reason, nextRoute, owner, dueAt, state}`. Retain individual links under one grouped problem for the same scope and root condition. A notification referencing a case does not create a second case.
2. Create a shared status predicate including open, acknowledged and in_progress. Exclude closed and resolved from urgent work. Normalize lead stage separately. Count only eligible distinct IDs from the same window as the destination. Give trial warnings an explicit section. Sort immediate integrity or trading issues, then waiting customer and overdue items, then upcoming work, with deterministic due time and ID ties.
3. Show a factual reason and one next step per row. Auto-group repeat failures, suggest the matching runbook, assign, snooze until a dated review, reopen when severity increases and suppress duplicates. Keep customer messages, financial actions and access changes manual. No AI or network service. Implement owner and snooze persistence with scoped audit and optimistic concurrency before exposing controls.
4. Move charts to Summary. Reuse CC14 definitions. Add visible last successful evidence and coverage. Separate unknown sources from genuine empty work and disabled sync. A quiet day should fit above the fold.

- **CC06-A** One acknowledged urgent ticket, one closed urgent ticket, two notices for the open ticket and a trial ending tomorrow. One live ticket across all badges, two linked notices, one separate renewal. The closed case adds no live urgency.
- **CC06-B** Inject source timeout, duplicate delivery and a reopened critical case. The queue explains the missing source, retains history and resurfaces the critical case without contacting a customer.

### CC07 · Build one accurate customer record

**P0 · L · high** · Prerequisites CC01 CC02 CC04 · C006 C008 C009 C011 C012 C016 C049

1. In Companies and Client360 use a single selected target object and one scoped detail loader. Keep a lightweight preview only if opening the full record reuses the same key, DTO and tabs. Move the directory to paged reads with stable sort and ID tie-break, full filter count, saved views and archived exclusion. Back restores position. Display product beside duplicate names.
2. Split admin.js getCompanyStats maintenance count from support count. Use the same open predicate as CC06. Keep lodging-specific bookings and rooms off Bar. Fetch scoped tickets, devices, usage, timeline and permitted totals at the authority instead of downloading the portfolio to filter client-side. Show recent limits with View all and a matching cursor.
3. Resolve each assignment by company and product. Include the saved operating profile, linked installation, usage denominator, status reason and provenance. Do not infer Bar from a company name. If the profile is uncertain show identity review. Distinguish no data shared, no compatible source and true zero.
4. Keep archive and restore behind a reasoned, versioned review. Reuse existing lifecycleOperationId per frozen intent. Display affected subscriptions, local limitations and unresolved balances before a decision. Do not imply that archiving a hosted company disables an offline till. Exclude destructive purge. Restrict event repair to its supported product after preview and audit.

- **CC07-A** Seed overlapping names, 22 tickets, 3 maintenance tasks and multiple licences. Confirm exact company, correctly typed counts, row 21, no stray room indicators and no portfolio-wide device response.
- **CC07-B** Change scope during a long stats load and archive from a second operator. First screen blocks obsolete actions and preserves pending work. Retry with the same immutable key yields one history entry.

### CC08 · Show what support can actually know about a Bar

**P1 · L · high** · Prerequisites CC02 CC04 CC07 · C050

1. Trace current services/bar-local sync manifests, receiver under supabase/functions/bar-recovery-v1, hosted projection migrations including 20261207160000 and 20261210120000 and the existing B and R sync tasks first. Draw a field matrix with producer, customer approval, tenant, product, installation, revision, receipt, business time, exposure and retention. Do not assume recovery objects are reporting tables.
2. Offer configuration readiness, paid feature versus local activation, versions, last confirmed sync per dataset, last acknowledged grant, backlog age and counts, optional aggregate trading, shift, stock and ledger exceptions only when the approved projection contains them. Show location and operator totals only where access permits. Exclude raw PINs, secrets, payment details and employee rosters by default.
3. For missing fields extend the existing versioned Cloud Sync projection with allowlisted data, selection permission, integrity check, monotonic revision, deletion marker and completeness watermark. Validate company and installation at ingestion. Acknowledge only after commit. Promote a consistent snapshot at once. Never operate a remote SQL console or depend on an inbound connection to a till. Bind the authorised desktop and PWA caches to the same scope and watermark.
4. When sync is disabled, never enabled or delayed, distinguish unknown and stale. Support an optional user-generated redacted, signed diagnostic file from the local authority with a readable preview, case ID, expiry and source time. Verify scope and integrity in isolation, label imported facts and reject stale or revoked access. It must not mutate live accounts. Reuse an approved existing route if available. No new mandatory service.

- **CC08-A** Disable Cloud Sync, block public traffic and sell, cash up, view cached reports and export a sample support file. No call leaves the local deployment. CC has no invented live status. Altered and wrong-company files are rejected.
- **CC08-B** Deliver snapshot 6 before 5, replay 6 and pause halfway through 7. CC, authorised desktop and PWA retain complete revision 6 until 7 is durable. Test profile change, revocation, old clients, deleted records and data minimisation.

### CC09 · Remove ambiguous credential and user actions

**P0 · M · high** · Prerequisites CC02 CC04 CC07 · C007 C010 C014 C015 C018

1. Only the staff PIN opener is wired in this view. Do not activate obsolete credential editors by default. If password and PWA actions are supported, expose each only after its authority and case permission pass. Otherwise remove the unreachable UI and link to the correct recovery route. Replace confirmReset's first-admin lookup at 972–979 with a target-bound chooser. Display masked identifier, name, status, role and scope for each eligible user. Require an explicit choice for multiple or inactive matches. Keep no option selected after changing company. Re-resolve the chosen immutable ID at execution. No implicit substitute when a person disappears.
2. Unify PIN reset, password recovery and PWA access review behind scoped read and preview. Validate existing policy in trusted code. Prefer the supported recovery process, never reveal an existing credential. Remove secret values from toast, log, local storage, URL, trace and clipboard. Reset eye toggles and clear temporary input when unmounted, cancelled, relocked or switched.
3. Trace admin.js 420–531 and the corresponding main handlers. Check current role, capabilities, last active administrator protection and effective PWA scope. Record nonsecret receipt, require case and reason, invalidate affected authenticated sessions according to the actual authority. A hosted change must never be presented as a local Bar PIN change. For local-only accounts route to the authenticated local reset instructions.

- **CC09-A** Test two admins in reversed response order, a user disabled mid-editor and a stale PWA write after switching customer. Exactly one intended account is affected, or the operation is refused.
- **CC09-B** Search synthetic traces, exports, history and retained component state for a canary secret after expiry and cancel. No occurrence. A disconnected Bar still authenticates under its existing local policy.

### CC10 · Turn Support into a reliable case workspace

**P0 · L · high** · Prerequisites CC02 CC04 CC07 · C013 C021 C022 C023

1. Replace SupportTickets modal with a case route. Use one conversation, a company evidence pane and one composer. Persist owner, status, urgency, next follow-up and activity. Show the exact audience above the editor. A private note must use a separately authorised internal store unavailable to customer sync, notification templates, exports and inbox callers. Do not expose that option until isolation is tested.
2. Unify body and status mutation semantics. At 2200–2208 never degrade a nonempty body to status-only. In admin.js 1314–1393 trace the separate status update, message insert and closed-to-resolved fallback. Inspect 20260805100000_support_inbox_operation_id_idempotency.sql and later definitions. Reuse the deployed version's operation field and validate payload identity. If unsupported add a compatible authoritative RPC for atomic message, transition, operation receipt and audit. Never silently downgrade closed.
3. Use the same sender and ticket ownership checks for desktop, PWA and replay. Derive author at authority. New reply, status-only, internal note and reopen are distinct intents. Retain a scoped draft on failure. Show saved, pending sync, delivered or seen only from corresponding evidence. The current ticket dialog open condition at 2472 compares a boolean with a string and is always false. Replace the trash icon with a named archive action if supported. Otherwise remove it. Provide reviewed cancellation and an immutable receipt. Never wire deletion just to fix the button. Mark existing delete policy for explicit review.
4. Link licence, document and device without losing draft. Provide local suggested responses from versioned templates, a redacted summary and manual copy. Replace upgrade mail and WhatsApp shortcuts with intentional handoff. Never send on customer selection or claim a launched editor delivered a message.

- **CC10-A** Disable the message adapter with nonempty body. Zero status calls. Then lose the acknowledgement after committing a message plus transition. Retry from the same client and exercise PWA replay. One message and one actual transition.
- **CC10-B** An internal note with canary text must appear only for permitted staff. Inspect customer response, synchronized copy, exports and outgoing preview. Test two responders, close versus new message and stale re-authentication.

### CC11 · Simplify lead management and preserve failed edits

**P1 · M · medium** · Prerequisites CC01 CC03 CC04 · C038 C039

1. Use one reducer for stage, follow-up, owner, probability, value, notes and losing reason. Define an explicit map between historic dropped or converted and current lost or won only where the real schema agrees. Keep unrecognised states in a review bucket. Ensure ExecutiveCockpit, Today, Leads and Bulk agree.
2. Wire the currently unused interest-filter setter to a labelled control or remove the phantom filter. Consolidate drawer shortcuts and edit panel. Check allowed prior stage and revision, finite probability in range and amount with currency. Require a timezone for appointments and a verified customer link for conversion. Rename actions that only update stage to Mark proposal prepared or equivalent. Do not claim communication or calendaring took place.
3. Check the returned envelope at 4382, 4391 and 4634. main 6980 onward can resolve a failure object. Keep the editor and draft on failure. Display saved feedback only for an authoritative row. Surface past-due follow-ups once. Archive dropped leads in an explicitly searchable history.

- **CC11-A** Return success false from each save path. The prior stage stays visible, notes remain editable and retry is possible. Test keyboard use and rejected reload.
- **CC11-B** Send concurrent changes to one lead and exercise a conversion into a duplicate-named company. Show a conflict for the stale version. History, counts and follow-up reflect the accepted change only.

### CC12 · Explain effective access and keep owner control

**P0 · L · high** · Prerequisites CC02 CC04 CC07 · C001 C004 C019 C051 C052 C053 C054 C055 C056 C057 C058 C059 C060

1. Centralise the selectors in LicensingWorkbench 81–234, AdminCentral 119–195 and Client360. Map by company, commercial product, operating profile and installation where applicable. Preserve `hospitality-pos` plus persisted `bar_only` eligibility. Missing profile cannot be treated as Bar. Keep Restaurant product behaviour unchanged. Label ambiguous or reconstructed legacy grants read-only until reconciled.
2. Default to Assignments with a customer finder and View access. Present base plan, paid add-ons, temporary overrides, limits, usage, local dependencies, owner choice, delivery revision and blocking reason as distinct rows. Open Plans for comparison, show all differences and allow explicit change only through one editor. Link Health queues to complete filtered records. Remove duplicate dead editors after imports and tests are proven.
3. Reuse the authoritative transition preview and assignment contracts where supported. Freeze product, licence ID, pricing snapshot, add-on set, effective dates, limits and revision. Preserve assignmentOperationId on identical retry. Reject mismatched key reuse. Drop inferred sibling additions. Preview remediation recipients, protect last administrator and re-preview after remediation. Re-read authoritative effective state.
4. Validate expiry in the selected business zone with exact UTC instant. Reject blanks, fractional counts and unsupported zeros. Distinguish inherit, explicit deny, explicit grant and revoke. Require reason, capability, impacted usage and a receipt. Never use getLodgeFeatures raw flags as a commercial bypass.
5. For Accounting, identify whether paid eligibility, valid local grant, owner activation, role, provisioning or UI readiness blocks use. When those checks pass, fix the actual local Accounting route from the add-on plan. Preserve reversible local switching, posted history and read access required for recovery. No universal grant, forced enablement, new heartbeat, mandatory sync or deferred Growth work.

- **CC12-A** Use the same company with two products, an older entitlement-only row, expired override, empty limit and missing profile. Reorder rows. Only the chosen eligible licence changes. A blank never saves as zero.
- **CC12-B** With a valid offline Bar grant disable and re-enable Accounting locally. Preserve postings and owner choice across restarts and stale grant delivery. Restaurant and unentitled accounts remain unchanged.

### CC13 · Complete the subscription request lifecycle

**P0 · M · high** · Prerequisites CC02 CC04 CC12 · C061 C062 C063 C064

1. Replace getAll(statusFilter,50,0) with controlled pagination using the supported offset argument, deterministic ordering and total or hasMore. Keep the selected ID independent of the current page. Isolate detail reads by request and target. Load attachments on request, with safe metadata and authorised views.
2. Model statuses from STATUS_META and actual legal SQL transitions. Keep quote, pro forma, payment review, approval, rejection, activation and customer receipt separate. A stored invoice document is not proof of delivery or payment. Do not create a second posted invoice for a pro forma. Bind exports to immutable document identity.
3. In SubscriptionRequests 145–168 preserve exact licence matching. Replace per-click UUID generation with the stable operation manager. Trace subscriptionRequests.js 165–258 including random fallback. Bind request revision, paid evidence, licence, company, product and requested package at the authority. Preview before approval. Enforce at most one activation per approved revision and write authoritative audit with the decision.
4. After successful commit keep the receipt when reload fails. Display local grant delivery separately. Preserve rejection rationale privately and keep customer-visible explanation explicit. Cancelled PDF export has no mutation effect.

- **CC13-A** Filter 101 requests and reach rows 51 and 101, then change filter during detail load. No stale record or double-issued number. Export and cancel never advance status.
- **CC13-B** Race two reviewers and lose the activation response. Wrong licence, product or payment evidence cannot activate. The accepted intent resolves to one grant and one receipt. A disconnected site shows awaiting delivery.

### CC14 · Separate financial meanings and currency totals

**P0 · L · high** · Prerequisites CC02 CC04 · C065 C066 C067 C068 C069 C070

1. Create a metric dictionary and one validated presenter for Dashboard, AdminToday, ExecutiveCockpit, Client360, AccountingDashboard and Bookkeeping. For each measure register owner, data source, population, currency, business zone, cutoff, basis, exclusions, completeness and drill-down route. Use the accounting authority for official totals. Missing metadata makes a measure unavailable.
2. Follow accounting.js 18–69, finance.js 125–150 and commercialBilling.js 32–106. Keep vendor subscriptions and payments separate from booking invoices, hospitality payment receipts, Bar sales and local Accounting. Label client invoices by book. A commercial payment may never be applied to a booking invoice. Provide a switch only where both books are authorised.
3. Render AccountingDashboard loading instead of default numbers while unresolved. Replace the fee sum labelled revenue, dollar prefixes, mixed arithmetic and paid-invoice annualisation. MRR is the authoritative monthly recurring subscription amount. ARR is twelve times that MRR only under the same definition. Paid receipts are their own dated flow. Do not substitute one source for another. Do not default unknown money to BWP.
4. Ask the authoritative source for grouped decimal totals with coverage and source dates. If a legacy result mixes currencies with no breakdown, suppress the aggregate and offer supported detail. Use the existing validated currency-scale contract, exact decimal arithmetic and locale display. Convert business dates to inclusive start and exclusive end instants. Show refunds, unallocated payments and exclusions explicitly.

- **CC14-A** Seed a BWP 1,200 annual recurring subscription and a BWP 50 monthly one on the simple recurring basis. Expect BWP 150 MRR and BWP 1,800 ARR, with a separate USD line and no mixed total. A paid booking has no effect on MRR.
- **CC14-B** Reconcile Revenue, By Method and Collections against the same ledger at midnight and month boundaries including a refund. An unavailable window and truncated 501st booking invoice must be disclosed.

### CC15 · Make billing, expense and document work retry-safe

**P0 · L · high** · Prerequisites CC02 CC04 CC14 · C026 C027 C028 C029 C030 C031 C032

1. In Bookkeeping 2982–3146 separate query state by ledger and filter. Require exact commercial assignment, currency, amount basis, charge period, due date and reason on a read-only confirmation. Use the current authoritative generation contract to compute the posted value. Remove misleading editable remnants only after confirming callers. Preserve the prohibition on direct invoice edits or deletes.
2. For generateCommercialInvoice and recordCommercialPayment replace per-submit UUIDs with the durable intent protocol. Inspect current SQL for admin_generate_commercial_invoice and admin_record_commercial_payment. Preserve row locking and payload comparison. Validate active assignment and unique charge identity or available balance under lock. Commit delta, allocation, audit and receipt together. Reconcile ambiguous results by operation ID before offering retry.
3. At 3063 use the existing money parser with the invoice currency's scale. Reject malformed, excess precision, unsupported currency, negative, zero and over-balance payments at both layers. Disable duplicate submit immediately. Display partial, remaining and settled values from the response or re-read. Never author a payment status in React.
4. Check reviewed expense input, date, revision and mutation response. Use authoritative logged correction or reversal for posted cost instead of silent loss. Regenerate reports from all matching rows, not the visible slice. Preview and print the same immutable document. Send using a separate confirmed delivery intent with explicit recipient. A delivery failure cannot create another invoice.

- **CC15-A** Inject commit followed by timeout, restart and repeat the same submission. Exactly one financial effect and one receipt. Same key plus changed payload must fail. Concurrent BWP 80 payments against BWP 100 cannot both post.
- **CC15-B** Test 0, 2 and 3 decimal scales, malformed separators and excess precision. Reject invalid expenses without losing editor state. Compare PDF, ledger, receipt, credits and totals after partial payment and failed dispatch.

### CC16 · Connect alerts to work without false acknowledgements

**P1 · M · high** · Prerequisites CC02 CC04 CC06 · C071 C072 C073 C074

1. Separate notification inbox state, case state and transport state. Map Notifications 79–101 to database.js 721–722 and notifications.js markRead and cleanup. Replace failure-as-zero with an explicit result through a compatible adapter. Preserve unread state on error. Mark all must show audience, filter and an upper watermark to preserve newly arrived alerts.
2. For Rules 200–230 validate the saved revision. Offer a read-only evaluation preview with matched organisations, deduplication decisions and next eligible time. Group identical source events under a stable rule, target and evidence revision. Avoid auto-sending, auto-closing or automatic destructive action. Give each rule one owner and a clear off state.
3. For Events 295–308 render the currently unused error state, guard the rules lookup and show source, attempt, recipient count, provider evidence, retry status and last error category. Distinguish operator acknowledgement from confirmed dispatch. Stop on unknown delivery status and reconcile. Check each response before refreshing. Require explicit retention preview for cleanup and retain audit history.

- **CC16-A** Mark all while a later event arrives and simulate a failed cleanup returning zero. The new event remains unread. Failed cleanup shows no success. A valid empty result is distinct.
- **CC16-B** Evaluate the same rule twice, retry and refresh the tab. One outstanding issue per source fact. No duplicate delivery. Manual acknowledgement never appears as external delivery.

### CC17 · Make communications deliberate and observable

**P1 · M · high** · Prerequisites CC02 CC04 · C020 C025

1. Split composer, audience preview, scheduled items and delivery history. In Broadcasts 2031–2068 validate content, audience, product, zone, start, end and expiry. Freeze the resolved recipient count and exclusions, require review if audience changes and preview actual wrapping on each supported surface. Archive expired content under policy. The trash action at 2135 has no rendered confirmation. Replace with a named, governed archive review or remove the control. Verify cancel produces zero calls.
2. Use an auditable outbox at the authorised central service if already supported. Reuse stable delivery keys for each approved recipient. Keep scheduled, accepted, delivered, expired, cancelled, failed and unknown separate. If no approved transport exists, offer a local draft and copy. Do not enqueue speculative sends. No outbound mail or web service required for Bar.
3. Verify EmailSettings against main 7265–7290. Read uses settings.manage_general while save and test use role checks. Verify how master checks resolve. Separate central config from lodge settings when necessary. Require scope and elevated permission. Represent unchanged secret, replace and clear explicitly. Never return credentials to renderer. Test to a single reviewed synthetic recipient with a stub transport.

- **CC17-A** Preview a long multilingual notice across a date boundary. Change target count before confirmation. Block stale approval. Repeat dispatch after a simulated lost reply with no second send.
- **CC17-B** Cancel configuration, simulate failed test, then save a port-only change. Unchanged secret remains intact. Wrong scope is denied. No real message leaves the harness.

### CC18 · Make diagnostics describe real coverage

**P1 · M · medium** · Prerequisites CC02 CC04 · C075 C076 C077 C078

1. Keep SystemHealth check definitions as an inventory. Replace large reads and the magic search probe with low-cost scoped diagnostics where the authority supports them. A successful IPC transport alone proves no data freshness. Record supported, authorised, validated, source time, elapsed, coverage and remediation per check.
2. Use a run ID, a bounded pool starting at three checks, per-check timeout and a separate result for recording history. A cancelled, timed-out or superseded check cannot overwrite a new run. Retrying a row must not mix snapshots. Preserve the last verified value with its timestamp. Distinguish denied, unsupported and offline from failure.
3. In SurfaceIntelligence separate fleet heartbeat, data sync, application version and actual usage. Replace top-five suppression with labeled subsets and drill-down. At taskcenter.js 367–397 add authoritative aggregate counts or a visible capped marker. State time windows and independent coverage per product. Do not infer no activity from no signal.

- **CC18-A** Return empty success, unavailable, permission denied, malformed and delayed success from different fixtures. Confirm the legend and history distinguish them and no late overwrite occurs.
- **CC18-B** Load 1,001 source events, including zeros and a missing product. Totals are complete or explicitly limited. A failed history write leaves results visible and offers a safe retry.

### CC19 · Give devices an actionable timeline

**P1 · M · high** · Prerequisites CC01 CC02 CC04 CC07 · C079 C081 C083

1. Join Overview and Devices on scoped installation plus device ID. Fleet health, sync queue, unresolved events, version and reporting source have different timestamps. Make each sortable with unknown last. Link customer and device in both directions. Keep a single drawer and invalidate stale selection on scope loss.
2. Use health.js 338 onward and taskcenter.js 86 onward. Show confirmed last sync, pending, failed, oldest age, unresolved count and whether evidence covers this machine. Distinguish sync disabled, unsent, outdated app and stale heartbeat. Offer local runbook, request fresh evidence and create case. Never silently replay financial work, force logout or reach into a site.
3. Push is a notification, separate from publication or verified installation. Confirm the exact product, version, affected set, exclusions, message and reason. Where the current method only accepts version, message and force, require an explicit all-eligible scope or keep unavailable until a scoped contract exists. No fake targeting. Require a stable receipt and inspect outcome per device.

- **CC19-A** Render two devices with same name, one stale heartbeat and successful last sync, the other healthy heartbeat and failed queue. The operator can identify the correct action and return to the original filter.
- **CC19-B** Preview notices in a synthetic product scope. Change eligibility before approval. No delivery on stale preview, unsupported audience or repeated confirmation. A sent notice does not mark a device updated.

### CC20 · Separate release discovery, approval and rollout

**P0 · L · high** · Prerequisites CC02 CC04 · C084 C085 C086 C087

1. Map Releases Features and App Versions to their true operations. Separate feature expiry from binary release control. Show product, channel, version, immutable artifact identity, revision, verification time, discovery state, deployment coverage and history. Sequence discovery and history by product and version like the existing list request guard. Preserve unavailable discovery as stale.
2. Converge change handlers on a single governed adapter where supported. Audit updateRollout, setStatus, applyAction and older adapters for remaining callers. Replace editingVersion-only matching with full release identity. At 482 and 487 reject empty, out-of-policy or noninteger percentages. Never coerce zero to ten. Show affected cohort before staging.
3. Preserve expected revision and exact fingerprint checks. Replace the time-derived reconfirmation ID at 491 with a retained operation ID. Cover adjust, pause, resume, retire and artifact approval too. Recheck state under lock. An artifact-only approval preserves paused state and rollout percentage. When unsupported, hide the mutation with a precise explanation.
4. Compare the release runbook to the ship runbook and latest migration. Require deployment evidence in an authorised environment before enabling actions. Validate with fake artifacts only. Preserve local Bar installation and offline update policy. No automatic external discovery by tills.

- **CC20-A** Create the same version in two products. Edit one and replace its artifact before approval. Stale review fails and the other product stays untouched. Reject blank, zero-as-default, decimal and 101.
- **CC20-B** Drop acknowledgement for pause, retry through restart and approve a replacement artifact while paused. One state change, preserved rollout, consistent history and no real update checks or publication.

### CC21 · Protect recovery and guide the operator through interruption

**P0 · M · high** · Prerequisites CC02 CC04 · C088 C089 C090

1. Keep StarterRecoveryWorkspace and starterRecovery.js separate from local Bar recovery and standby promotion. Restrict the company picker to approved source types and label recovery as a disposable destination. Display operation, source ID, destination ID, case, operator, reason, captured time, consistency warning and expiry. List-read failure must show Retry, never a clean empty workspace.
2. Derive enabled steps from the authority's allowed state transitions. Begin, choose, stage, seal, preview, approve, execute, verify and discard each require the correct state. Use the existing operation ID and binding. Revalidate package digest and approval before execution. Never persist the passphrase in draft, audit or package metadata.
3. Resume by authoritative status after each interruption. Show verification outcomes and reconciliation counts before any completion claim. Discard only a proven disposable target following separate review. Prevent execution against live source. Link Bar operators to the existing local recovery route and runbook.

- **CC21-A** Use fictional package and disposable destination. Interrupt after each step. Wrong passphrase, changed package, expired approval or wrong product fails safely. Reopen resumes from the last confirmed step.
- **CC21-B** Verify mismatch prevents completion. Compare source fingerprints before and after, including failure and discard. A repeat execute never imports another copy and no passphrase is retained.

### CC22 · Scope implementation work and payment setup

**P0 · M · high** · Prerequisites CC02 CC04 CC07 · C034 C091 C092 C093 C094 C095

1. Rename Implementation Add-ons to Managed setup and replace placeholder copy. Show only available implementation workflows for the selected product. Website Build and Payment Links Readiness are implementation checklists. Never present them as the entire Bar add-on catalogue. Keep explicit selection and no active-lodge fallback.
2. Key each form by operator, tenant, product and workflow. On target change cancel reads, clear selected provider, verification result and editing modal. Preserve a nonsecret draft only under approved secure policy. Migrate ambiguous localStorage entries to a review state without displaying them under a new target. Show owner, due date, prerequisites and blockers. Combine upsert and appendEvent into one versioned audit transaction or reconcile by operation ID before retry.
3. For PaymentGatewayConfig 66–84 decode provider results separately from the dashboard. Ensure provider save and diagnostics use the current authorised target. Inspect preload 1209–1212, main 14982–15008 and 15410–15430, payments.js 59–67. The verification path does not carry the selected lodge. Disable it for CC pending a scoped validation contract or label a truly generic sandbox check separately.
4. Never send a raw customer secret back to a form or log. Use masked configuration state, fixed non-production verification fixtures and explicit provider scope. Do not advertise any hosted payment dependency in local Bar selling. Preserve current callers using the ordinary settings route.

- **CC22-A** Open a draft for A, switch to B during a delayed load, attempt to reopen and simulate storage full. No notes, provider values or verification status cross targets. A failed audit append cannot yield a verified launch.
- **CC22-B** Fail only the gateway dashboard and save a configuration under a permitted test target. Show known settings and failed dashboard separately. Generic verification cannot satisfy target readiness. No live provider calls.

### CC23 · Give history, export and bulk work provable scope

**P0 · L · high** · Prerequisites CC02 CC04 · C024 C096 C097 C101

1. In ActivityLog 2493–2516 send the same company, product, date bounds and normalised search to list, totals and export. Search before paging. Render actual page controls, reset the page on filter changes and offer continuation beyond the current load limit. Use a stable cursor sorted by time and ID with one as-of watermark. If the current summary cannot filter, hide it for filtered views until extended. Show completeness, actor, reason, target, before and after, event source, operation ID and receipt.
2. Replace 2564 and 2581 export of unfiltered logs with explicit Current selection or All matching, count and scope preview. Check utils/adminExport.js and main 7005 and 7031. Authorise and reconstruct sensitive rows in trusted code using a projection allowlist. Validate values, handle spreadsheet formulas as text, encode printable output, redact restricted details and audit export. Distinguish cancellation. Preserve non-CC consumers.
3. In BulkActions 31–69 separate resetSelection, loadRows and batchResult. Render outcome outside the conditional selection section. Never clear results during refresh. Decode negative envelopes before reload. Keep action and retryable selection on rejection. Admit the same legal transitions as single-item flows. Lead soft delete must be separately explained. No financial bulk mutation.
4. Freeze entity, IDs, revisions, action and payload. Preflight each item, show included, excluded, conflicting and denied counts without disclosing unpermitted records. Execute as idempotent item actions tied to one batch. Reconcile ambiguous items before retry. Persist an authorised result view across restart.

- **CC23-A** Insert one matching event at row 100 in a 100-row page set. Search from page one, compare selected company, summary, export count and exact event IDs. Test save cancellation, multiline text and a text cell beginning with equals.
- **CC23-B** Reject all five fake items and reload. The error and failed set remain visible. Then succeed three, reject one and lose one response. Resolve the unknown before retry. No duplicate notification or missing history.

### CC24 · Isolate test reset from ordinary support

**P0 · M · high** · Prerequisites CC02 CC04 · C036 C037

1. Remove Reset from the search and bulk group. Keep off by default. Verify environment classification and eligibility at authority. A visible test-mode feature alone is insufficient. Authorisation to enable mode is separate from approval to reset. Unknown feature state, failed audit read or missing preview blocks execution. Retain safe, masked diagnostic evidence.
2. Replace catches at 3912–3913 with explicit state. Bind preview in trusted service to actor, disposable target, mode, days, affected counts, record revision, audit identity and expiry. Show protected exclusions, snapshot time and a human-readable target. Any edit, active user change, scope change or new relevant data invalidates the preview and clears confirmation.
3. Trace admin.js 1642–1699, reset_test_data and subsequent audit/cache calls. Revalidate the binding under lock with a stable intent key. Write reset and authoritative audit together or leave unavailable. Separate post-commit refresh and cache invalidation outcomes. Do not add a generic destructive console. Use synthetic disposable fixtures only.

- **CC24-A** Switch companies, edit mode, change counts, age the preview or revoke elevation between preview and submit. Every invalid combination must be blocked with zero mutations.
- **CC24-B** Run only in an explicitly disposable isolated fixture. A lost response reconciles one audited result. Simulate cache refresh failure. The operator sees committed plus refresh pending without another reset.

### CC25 · Qualify delivery and preserve rollback

**P0 · M · high** · Prerequisites CC00–CC24 as applicable · C001–C101 release

1. Use the Verification checklist. Require a failing-before and passing-after assertion per fixed defect. Attach the exact source revision, fixtures, screenshots, accessible interaction evidence and count reconciliation. Record existing failures separately. Never update a snapshot just to obtain a green result.
2. Stage the trusted contracts first behind compatibility adapters. Roll out read-only routes to internal testers, then individually verified low-risk actions, then gated high-risk actions. Record an explicit switch and owner for each slice. Keep unsupported operations disabled with useful instructions. No customer rollout until actual release gates pass.
3. Exercise a previous client against new service contracts and the current client against an older compatible service. Rehearse rollback to a working read path with writes disabled. Preserve durable intents, receipts, pending sync and audit history. Do not undo posted entries or replay a different operation key. Stop on any wrong customer render, hidden failure, duplicate effect or unauthorised call.
4. Record manual impact per change. Internal audit and CC-only styling require no Bar guide update. Any Bar-facing flow requires the approved manual, quick-start where applicable, screenshots, evidence, checksums, packaging and offline open and save under an ordinary authenticated Bar account. Keep internal mechanisms out of customer PDFs.

- **CC25-A** Run the applicable baseline, acceptance and build commands on the current branch. Review outstanding reds and explicit exclusions. A remaining unknown critical contract blocks only the affected rollout and any dependent release.
- **CC25-B** Roll back with one unresolved payment and one incomplete sync. Re-enter with the same IDs, no removed evidence and a working local Bar. Confirm the original Growth deferral and Restaurant separation remain intact.
