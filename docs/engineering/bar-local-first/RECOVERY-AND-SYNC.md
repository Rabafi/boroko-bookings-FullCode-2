# Local Bar · Backups, recovery and Cloud Sync registration

14 December 2026 · RS00–RS20 · Part of the single Version 2 implementation plan. This is a specification for future authorized work. All 63 cases are proposed tests. This chapter does not change any app, account, grant, plan price, live schema, policy or customer data.

**Start in the existing worktree.** The master is `Bar-implementation-v2/IMPLEMENTATION-PLAN.md` in the current handoff. The chapter in `docs/engineering/bar-local-first/RECOVERY-AND-SYNC.md` is its repository reading copy for an implementer already working there. Track these IDs once in `docs/engineering/bar-local-first/RECOVERY-AND-SYNC-WORKLIST.csv`. Record evidence for `RECOVERY-AND-SYNC-ACCEPTANCE.csv`. The pointer in `REMAINING-REVIEW-WORKLIST.csv` adds no extra task. Never import historical statuses over current work. Do not restart completed batches.

## Which instructions govern this work

- Keep the active READ-FIRST exclusions and finish or preserve Stage 1 safety work. Integrate RS00–03 and RS12 with unresolved critical work now. Use RS05–11 with B12 and F30. Use RS12–18 with B01–03, B11, F09, F10, F15, F26, F42, R01, R17 and R18. Pair RS18 with CC08, CC12, CC13 and CC21. Run RS19–20 as release gates with B20 and CC25. An overlap is a single implementation with cross-linked acceptance evidence.
- RS numbers identify cards, not a mandatory blocking sequence across independent paths. After RS00, start the local path RS01 → RS02 and RS03 → RS05 → RS06 → RS07 → RS08. Build RS04 over RS01–03, then RS09, RS10 and RS11 once their inputs exist. The account path can proceed independently through RS12 → RS13 → RS14 → RS15 → RS16. Combine the results for RS17 → RS18 → RS19 → RS20. Respect each card's listed dependencies. Older references to keeping remote licence and recovery transports off mean their direct connections remain disabled. Only an authorized purpose inside Cloud Sync may replace them.
- Scope is modern local Bar and its necessary contracts, preserved Legacy compatibility, authorized reporting clients and the specific Command Central evidence flow. Keep Restaurant, hosted Starter recovery, other hosted customer workflows, unrelated reporting products, Growth and Multi-Outlet outside this work. Do not add or remove entitlement products. Respect existing server rules on every financial mutation. Preserve the local Main Server as the trading authority in local Bar. Keep existing authoritative RPCs on their applicable hosted paths. No cloud fallback for an unavailable local writer.
- Before changing a file, find the current symbol and all callers. Check the working tree, tests and effective database definitions again. The reviewed locations can drift. Never edit a generated build, use a production account to test, create a real owner account, run an installer on a customer's computer or infer deployment from source. Use fictional data, synthetic keys, isolated clusters and authorized disposable systems. If a prerequisite is missing, hold that dependent action, document the exact evidence gap and continue independent cards.
- The six native prompts and two cloud display observations came from an isolated component exercise. The original UI assertion ran 3 of 4 green and expected `adminRestoreDrill` in modern preload. The modern physical point test uses `adminVerifyRecoveryPoint`. The Legacy path is separate. No installed restore, real-world usage frequency or production entitlement round trip was established. Keep test results distinct from forecasts.

## Customer experience to implement

The owner should be able to answer four questions immediately. When did this PC last save my Bar? What would survive if this PC were lost? Has a copy actually been tested? What, if anything, should I do now? Keep Cloud Sync account and licence delivery visible even if the owner never sets up a cloud backup.

| Location | Show first | On action | Never do |
|---|---|---|---|
| New local owner or first eligible upgrade | **Connect Cloud Sync to get your licence and purchased add-ons**. Show business name and a short explanation of data sent. | Create account or sign in, verify, confirm this Bar, check licence and show the local result. Offer Continue offline and Import signed licence file. | No automatic registration, preselected upload of sales or backups, gate on first payment, prompt for every bartender or forced collection of staff email. |
| Owner setup checklist | One persistent, resumable task. Use “Finish verifying your email”, “Confirm this Bar”, “Check your licence” or “Installed on this Bar” according to evidence. | Resume at the first incomplete step without repeating local setup. Link to Manage Cloud Sync and Subscription & Access. | Do not hide a failed grant behind an account-linked banner. Do not use a new wizard per page. |
| Backups & recovery | Last PC save, separate copy, latest test with its own date and verified recovery coverage. One next action and an always reachable emergency guide. | Each time or status opens its evidence. The action opens only the relevant step, protective checks or recent result. | No list of raw database fields, blank promotion form or warning about absent specialist equipment. |
| Cloud Sync | Account and business, licence delivery, reporting and encrypted recovery as independent rows with dates and Manage. | Show purpose, pending status, last confirmed result, next step, who may perform it and what data leaves the PC. | No inferred backup from a report, no hidden sign-in in the backup accordion, no claim that a support change is already installed. |
| Welcome or locked-out operator | “Can’t connect to my Bar” and “Recover or move my Bar”. Local service and disk advice with a safe support reference. | Guide ordinary reconnect first. Open the isolated replacement flow on a suitable machine only. | No credentials, admin diagnostics or requirement to open a broken workspace. |
| Staff shift | Permitted local trading and only the specific issue preventing an action. | Give an owner handoff if a protected step is required. | No account creation prompts, backup reminders, licence internals or new permission. |

### Primary action selection

Choose the highest applicable row, show the remaining facts quietly and keep emergency help and Cloud Sync management accessible. Only a genuine authoritative trading guard changes trading availability. The owner setup screen prioritizes account connection independently of the recovery page's priority.

| Condition in priority order | Owner action | Safe behaviour |
|---|---|---|
| Wrong scope, lost authority, unfinished takeover or unresolved operation | Check connection, review incident or check progress | Preserve existing identities and evidence. Disable conflicting actions. No new job on a timer. |
| Protected evidence unavailable, stale identity or unverified role | Retry local check or ask owner | Keep last proven time explicitly dated. Exclude other scopes entirely. |
| No usable local save, schedule failed or disk pressure | Save a backup now, repair schedule or review space | Show what was last saved. Preflight before starting a new job. |
| PC save succeeded, separate copy incomplete | Set up a separate drive, reconnect the registered drive or retry copy | State “Saved on this PC” with time. Keep the same base. |
| Missing key check or untested kit | Check recovery key or Test a backup | Show which copy this will test and that live trading data remains unchanged. |
| Confirmed point has aged or an automatic check is overdue | Review last result, reconnect or schedule next safe check | Use configured windows per source. Never invent a target or continually repeat the warning. |
| Healthy local protection and incomplete owner registration | Connect Cloud Sync or resume the precise step | Explain licence delivery. Preserve an intentional offline choice and offer a quiet checklist entry. |
| Healthy and complete | View history | No attention banner. Save now and specialist tools remain secondary. |

### Local evidence and rendering contract

The names below describe proposed internal model fields. Adapt them to verified existing types. Do not expose new HTTP endpoints for every visual field or implement a second ledger. Separate execution state, evidence quality and age. A recent failed attempt can coexist with an older successful backup.

```text
Scope = business_id + applicable_outlet + authority_id + epoch + device_id + operator_id + session_generation
Artifact = scope_of_source + family + artifact_id + source_identity + content_digest + captured_instant
Fact<T> = { read: loading | available | denied | unsupported | unavailable,
            value?: T, observed_at?, scope_revision, error_code? }
Protection = { schedule, latest_pc_package, latest_physical_base, archive_coverage,
               independent_copy, owner_key_check, last_test, pending_jobs,
               standby, cloud_point, most_recent_attempt, next_due }
Job = { original_id, kind, approved_scope, canonical_payload_digest, stage, last_receipt,
        last_attempt_at, next_allowed_check_at, safe_reason_code }
Delivery = { account_state, verified_business_link, purpose_permissions, request_id,
             request_digest, authority_generation, delivery_revision, published_version,
             verified_version, installed_version, installed_digest, last_receipt, last_error }
```

1. Keep business-level evidence durable independently of the person viewing it. Use the current actor and session to authorize reads and invalidate views. A signed earlier generation is usable only through the specific validated migration or recovery process. Never mix it into current health by matching a name.
2. Identify times separately for file creation, data through, last checked, tested at, last confirmed by receiver and last visible refresh. Use UTC instants in storage and show explicit local zone, absolute date and relative age where useful. Untrusted clock, missing chain and absent receipt stay unknown. Use the approved product schedule and grace values. Do not hard-code a global freshness promise.
3. Render “No backup yet” only for a successful, correctly scoped empty inventory. Render “Couldn’t check backups” on read failure. Show “Last tested 11 Dec using the 10 Dec copy” only from matching evidence. Show “Uploaded, waiting for confirmation” until the independent receiver is satisfied. Example dates are fictional.
4. The service is authoritative for actionable state. Verify destination identity and bytes before claiming copy success, artifact coverage before recoverability, isolated replay before tested and matching local installation before licence applied. A renderer boolean, existing filename, successful HTTP response or green sibling card proves none of those.
5. Keep configuration, sign-in and revocation distinct. Preserve local approved data, till evidence and installed rights according to existing terms when a cloud purpose is paused. All actions require current authorization even if the button was visible when the page opened.

### Cloud Sync state machine and minimum data

| Lane | States and proof | Resume rule |
|---|---|---|
| Local recommendation | unseen → offered → deferred or owner requested setup | Persist only locally per business. A deferral is resumable and never an internet permission. |
| Account | no session → verification pending → verified, or expired, revoked, unavailable | Existing accounts may skip creation. Use the real verification proof. Stop on wrong user. Never persist a one-time code. |
| Link | unlinked → confirming business → linked, conflict or unknown | Query the authoritative link after an ambiguous reply. Link the exact business and current owner. Never infer identity from name or email. |
| Licence | not checked → queued → receiving → signed document verified → locally installed → projections confirmed | Preserve current valid rights during failures. Show owner action needed, no assignment, unsupported version, expired, rejected or unavailable separately. A matching receipt may skip a repeated install. |
| Owner choice | purchased and locally available → enabled or disabled → dependencies and role evaluated | A commercial assignment does not replace the owner's settings or the user's permissions. |
| Reporting | disabled → configured → pending → confirmed through source sequence | Only approved reporting fields leave the Bar. One batch may contain zero licence information. Show coverage separately for each authorized projection. |
| Encrypted recovery | disabled → ready → copying → uploaded → confirmed point → tested where proved | Explicit approval is separate from joining. An old point remains dated and may be stale. No automatic restore. |

**Minimum signup scope.** Use only the verified account flow, exact business and authority proof, product and compatibility data necessary to request a grant, and the explicitly described delivery receipt where approved. Do not send raw sales, customer lists, passwords in logs, employee details, stock, accounting ledgers, journals or backup contents for a licence check. The optional reporting and encrypted backup purposes use their own approved data contracts. No background support telemetry. A fresh installation cannot learn an unseen remote assignment while offline. Explain the choice of a Cloud Sync check or a valid signed file.

```text
on owner setup, explicit Sync now or an eligible authorized scheduled check
  read local configuration, current authority, owner authorization and purpose
  if purpose disallowed, stop before creating an internet client or renewing a token
  if no verified link, offer the missing account or business step
  obtain or resume one durable delivery request for this scope
  reconcile any unknown previous delivery before generating another ID
  recheck approval and scope at the transport, then fetch or resume the signed decision
  if unavailable, keep the last verified grant under its original terms and show next step
  recheck current scope, policy and installation authority before applying
  if owner authorization is required and absent, preserve safe pending state for the owner
  verify signed content, business, version and validity using the existing trusted installer
  confirm installation receipt, exact version and digest, then reread both local projections
  acknowledge only the approved minimum delivery receipt through Cloud Sync
  if acknowledgment fails, resume that receipt only
  evaluate owner switches, prerequisites and current operator capabilities independently
```

**Retry rules.** Retry transient timeouts and temporary service unavailability with the same identity, bounded exponential delay and jitter. Respect server backoff and policy changes. Expired session, wrong owner, unsupported client, mismatched business, rejected signature, stale authority, missing prerequisites and permanent permission failures require an explicit correction. Do not loop, fall back to a broader transport, create a different grant to escape a conflict or clear the last valid state on a failed read. Real expiry and an authoritative change remain governed by the verified commercial contract.

## Engineering cards and proposed acceptance cases

Renderer component paths are relative to `src/renderer/src/components/hospitality-pos/` unless specified. Local service and operation paths are under `services/bar-local/src/`. Recheck file names and symbols on the implementation branch. For each card, record the failing or baseline observation first, then implement, then run A, B and C with independent fixtures. Every case below is mandatory for the affected path. Store outcome and evidence once under its ID.

<a id="rs00"></a>
### RS00 · Reconcile the running checkout and reproduce the actual failure

**P0 · S · high** · Coordinate with Read first, B00, R01, R18

1. Read AGENTS.md, PROJECT_STATE.md, docs/ARCHITECTURE.md, the active READ-FIRST and the current local Bar, core and CC trackers. Capture HEAD, dirty paths, source hashes, packaged versions, latest effective local migrations, receiver version and test preconditions in the same evidence directory as the active work. Preserve previous results and cite any existing fix once. Confirm the actual local Bar route, installed feature gates, app identity and Main Server role before collecting evidence.
2. Trace `/hpos/system-health?tab=recovery` via `HposSystemHealth.jsx` into `BarRecoveryPanel.tsx`. Record all six controls below, their props, pending state, preload method, main handler, local client, backing operation, authorization and result. Record the cloud account, schedule and replacement paths separately. Refresh line locators by symbol. Inspect the modern and Legacy bridges independently. Work in source, never edit generated build or packaged copies.
3. Repeat the Electron probe in an isolated userData directory with fictional business, no customer connections, scratch-only outputs and a recorder replacing the bridge. Exercise each action from a fresh mount. Count sends and capture in-context feedback. Baseline included six unsupported native prompts in Electron 42.11.10, no corresponding stub submissions, stale labelled as first pending and one invisible upload failure. The separate combined probe stopped early. Reproduce before assigning a new result.
4. Run the source assertion and trace the actual artifact type on each client. Preserve the original failure in evidence. Only correct the assertion after proving the modern PITR flow, the supported package test flow where applicable and the Legacy contract. Never add a dummy API or reduce checks to a string match.
5. Create a disposable test matrix for clean and upgraded single PC, separate main PC and paired till, disconnected till, practice, replica, replacement, owner, manager, staff, revoked and expired sessions. Include a never-synced site and one with previous paid rights and a backlog. Recheck policy on the actual installed build before release.

**Prove the following before closing RS00**

- **RS00-A** Fresh owner, no reason saved. Record separate before-and-after traces for base, copy, keys, drill, journal and encrypted export in Electron. Expect exactly one accepted invocation per valid confirmed interaction after repair.
- **RS00-B** Render with an aged cloud point, close the details, reject a manual upload and switch Bar during a slow read. Expect the correct dated state, visible failure in the originating card and zero frames showing another Bar.
- **RS00-C** Compare fresh and upgraded test installations against checked-in bridge and function signatures. Preserve all outstanding failures and previous worklist status. An unavailable environment remains explicitly unverified.

<a id="rs01"></a>
### RS01 · Replace the six unsupported prompts and make submissions safe

**P0 · M · high** · Coordinate with RS00, R16, F30

1. In `BarRecoveryPanel.tsx` replace `requireAuditReason` and the shared remembered reason at the boundaries of `act`, `exportTillJournal` and `exportRecoveryOperations`. Use one controlled, labelled React dialog with a discriminated action, immutable selected input, current actor/scope and an empty per-action reason. No native prompt or previously entered text. Use a clearly visible validated routine reason choice only if supported by the service. Let the owner edit it. Sensitive actions always require explicit confirmation of the consequence.
2. Trim the reason and enforce the existing minimum of 8 characters and the effective service maximum on both sides. Validate operation-specific inputs before enabling Confirm. Keep existing service confirmation literals. Show what will be saved, where it goes and what could stop trading. Escape or Cancel before submission clears state, returns focus and emits zero requests. Handle file-picker cancellation independently. Once dispatched, leaving the view cannot imply the job was cancelled.
3. Set a synchronous submission latch before awaiting anything. Recheck trusted local profile, business, authority, epoch, outlet, device, operator and role against the captured intent immediately before dispatch and again in the service. Reject scope changes, stale credentials and wrong machine. Clear sensitive state on hide, expiry, failure or unmount. Ignore late updates for an old view. Show a specific denial or pending result beside the triggering action.
4. Keep the `adminCreateRecoveryBase`, `adminCopyRecoverySet` and `adminVerifyRecoveryPoint` job contracts. Keep `adminExportRecoveryKeys` and the two till export flows on their actual direct file contracts. Never force all six through the same retry mechanism. Route all re-entry and ambiguous outcomes through RS02. Preserve working keyboard access and standard Electron security settings.

**Prove the following before closing RS01**

- **RS01-A** For each action enter whitespace, 7 characters, valid reason, cancel, reopen a different action and change actor. Invalid, cancelled and stale attempts produce no effect. No reason, passphrase or previous selection leaks.
- **RS01-B** Double click, press Enter twice and invoke the equivalent shortcut during the same frame. Expect one accepted command, one audited action and predictable focus after completion.
- **RS01-C** Refuse a protected action in the service after a valid dialog opens, cancel the native save and simulate disk failure separately. The operator sees denied, cancelled and failed as distinct results with no false saved receipt.

<a id="rs02"></a>
### RS02 · Recover pending work across crashes and timeouts

**P0 · L · high** · Coordinate with RS01, F30, R16

1. Trace the existing `savedJob`, `scopeFingerprint`, `profileKey` and poll path around panel lines 845–940. Persist the original request ID and immutable normalized body before the first send using the existing durable job mechanism. Keep a scoped nonsecret handle in the renderer. Where the current browser record holds reason or body, migrate it into protected local storage without regenerating the ID. Do not delete an unreadable legacy entry. Provide safe review and retain evidence.
2. For a job, atomically claim by business, authority generation, device or applicable scope, kind and request ID under server enforcement. Compare canonical payload, validate actor on every lookup and reject conflicting reuse. Restore the original job after reload. A timeout enters checking, never fresh submit. Poll a bounded interval with jitter while active. Resolve via authoritative receipt first. Allow exact-body retry only when the operation contract proves it idempotent. For unknown, missing or conflicting evidence keep the request and offer owner review with a safe reference.
3. Persist each durable stage separately, including the base and destination receipt. Release UI latches on local exceptions while keeping unresolved server intent. Prevent a second tab or process from bypassing the service lock. Clear pending state only on a matching terminal response after reading authoritative results, or separately audited resolution. Keep a completed receipt available after refresh.
4. Direct file exports need their own outcome handling. Distinguish no selection, pre-write failure, write attempted with unknown disposition, verified save and frozen device awaiting reconciliation. On ambiguity inspect local receipt and destination first. Never automatically repeat a freeze, recreate a one-time key or assume no effect. Keep secret material out of job payload logs, localStorage, analytics and support output. Leave a visible route to safe resolution.

**Prove the following before closing RS02**

- **RS02-A** Kill the renderer before send, after service commit and before presentation. Recover the same ID after restart with one effect and one matching terminal receipt.
- **RS02-B** Replay a different body with the same ID, poll as another operator, open two windows and simulate a missing job. Conflicts and unauthorized reads fail closed. A missing receipt remains reviewable without silent deletion.
- **RS02-C** Crash after a direct export changes the till state but before the final file confirmation. Verify the device stays protected and the export is inspected through its original identity without another automatic freeze.

<a id="rs03"></a>
### RS03 · Build one truthful local protection read model

**P0 · M · high** · Coordinate with RS00, B12, R16

1. In `services/bar-local/src/admin.ts` trace inventory near 393–424, protected reads around 1754 and 1817, and schedule state near 1841. Join existing bounded reads into a typed snapshot or an equivalent single local selector over verified responses with matching scope and generation. Reuse shared contracts and update preload typings. Return availability per source. Unknown, denied, unsupported, stale and verified-empty must be distinguishable. Avoid one failed optional read erasing every good source.
2. Separate the Windows backup packages, physical bases, archive continuity, independent copies, key readiness, isolated drill evidence, standby, recent jobs and cloud receipts. Use authenticated capture/completion times and identifiers rather than file order. Inspect the most recent attempt separately from the last good success. A new manual base must update its own row immediately after readback. Never derive that result from `packages[0]` of the Windows inventory.
3. Validate business, authority lineage, system identifier, major version, artifact ID, integrity, scope and readiness. A matching manifest and file presence are only inventory evidence. A drill must refer to the precise tested source, target and observed transaction boundary. Never label a newer untested backup as tested. Never use newest WAL timestamp across a gap as recoverable coverage.
4. Protect full reads with existing service permissions. If a staff summary is needed, introduce a separate allowlisted minimal read checked by the service. Otherwise show an owner handoff and skip privileged calls. Never return paths, secrets, customer rows or topology to ordinary staff. Cancel old reads on role/profile change and reject late frames. Keep timestamps as instants and apply the configured display zone with an explicit label.

**Prove the following before closing RS03**

- **RS03-A** Make a manual base while the latest Windows package is yesterday's. The base shows today, the scheduled row stays yesterday, and restore verification stays untested.
- **RS03-B** Mix wrong business, previous epoch, old cluster, wrong major, untrusted manifest, newer untested base and archive gap. No unrelated row establishes current coverage. Prior validated evidence remains dated.
- **RS03-C** Deny one read, lose one source, render a staff view and change roles mid-load. Other verified information remains usable within permission. Protected fields never appear in the staff response.

<a id="rs04"></a>
### RS04 · Replace the long page with an owner summary and one next action

**P1 · M · medium** · Coordinate with RS01–RS03, R01, R16, W06

1. Keep the route, old navigation links and tab identity. In `HposSystemHealth.jsx` and `BarRecoveryPanel.tsx` use the customer label “Backups & recovery”. Extract a pure summary selector and small components for current protection, recommended action, Cloud Sync, history and emergency guidance. Reuse the app design system. Preserve hidden specialist capability behind purposeful navigation. The preview is illustrative and cannot be embedded as the product.
2. Show the last successful save on this PC with type, a separate copy with the surviving location category, the last successful test with source date and verified coverage if available. Pair each with a time, status word, accessible icon and plain next step. Put Cloud Sync account and licence progress in its own visible row. Include “Manage” even when an upload is possible. Keep “I need to recover my Bar” always discoverable. Do not use a single green score.
3. Choose the primary action using the decision table above. Allow Save a backup now, Set up another drive, Finish saving the key, Test a backup, Resume setup or View history as applicable. Hide unconfigured standby diagnostics, manual timestamp entry, raw checksums, forced promotion, key contents and emergency export controls from the ordinary view. Preserve direct navigation to the right workflow for authorized operators.
4. Replace duplicate lists with one paged timeline keyed by artifact family plus ID. Show saved, checked, tested, copied, transferred, confirmed and failed events with distinct evidence and links to a parent. Show unfinished work at the top. Open the exact result after completion. Do not reorder a successful event because another step was retried.
5. Provide visible focus, keyboard and touch support, polite progress, one alert for a new actionable failure, textual state plus color, translated strings, wrapping names, accessible dialogs and no fixed footer obscuring content. Test 390 px help layouts, 1024×768 shared tills, 1366×768 desktops, 200% zoom and long translated labels. Retain authorized advanced details with progressive disclosure.

**Prove the following before closing RS04**

- **RS04-A** On a healthy single PC with no standby show a clear saved time, independent-copy status, last test and a single primary action. No pending enrolment or disabled promotion form.
- **RS04-B** Walk a new owner through first save and a returning owner to a failed copy with keyboard only. No database terminology or file selection is needed to interpret either result.
- **RS04-C** Navigate to the old tab, filter a mixed timeline and expand a failed job at large zoom. Steps and focus stay visible, timestamps include zone, and opening history starts no job.

<a id="rs05"></a>
### RS05 · Commission both schedules and protect storage

**P0 · M · high** · Coordinate with RS02–03, B12, F26, F31

1. Inspect `services/bar-local/packaging/windows/install-server.ps1` and `install-backup-task.ps1`. Verify the registered task definition, actual account rights, service startup, configured path, last result, run log, next run and exclusions after install, upgrade and repair. Default source values observed were hourly plus startup and daily triggers, 24 hourly, 7 daily and 4 weekly. Read deployed settings. Show when explicitly skipped, unavailable, never run or failing. Never infer success from installation alone.
2. In `server.ts` and `operations/recoveryJobs.ts` keep `startRecoverySchedule` as the single owner of the eligible daily physical base check. Preserve the existing per-day stable identity, current compatibility and overlap guard. Ensure age checks select a trusted current database and compatible generation. Preserve practice, replica, disabled archive and replacement exclusions at both startup and execution. Handle a failed same-day job through its status and an audited retry policy. Never spin or allocate a fresh job each minute.
3. Validate durable write permissions, archive continuity, conservative size estimates, live database headroom and destination free space before work. Coordinate heavy writers and drills with the existing service lock and persisted state, including Windows jobs where overlap is unsafe. Service restart must inspect unfinished work before taking the lock. A live lock or unknown owner cannot be discarded by the UI.
4. Keep existing retention policies separate. Inventory dependencies for each base, archive chain, encrypted copy, hold, active replacement and last verified recovery before suggesting cleanup. No new automatic pruning of recovery bases, unacknowledged operations, evidence or keys. Defer optional work when space is low. Only clean verified disposable scratch owned by the exact job. Explain how to free space safely without deleting the data directory.

**Prove the following before closing RS05**

- **RS05-A** Test a skipped task, a duplicate trigger and an upgrade with custom destination, runner identity and retention. Health reflects actual registration. Exactly one eligible execution starts and settings survive.
- **RS05-B** Present yesterday's base, a fresh base from another database, disabled archive, wrong system clock, practice and standby independently. Only the eligible current main host creates work. No retry storm after persistent failure.
- **RS05-C** Run out of space before the job and midway through a write, then restart. Prior valid copies and database headroom remain protected. No partial file appears as good or gets promoted.

<a id="rs06"></a>
### RS06 · Set up a separate drive once and retry just the failed copy

**P0 · L · high** · Coordinate with RS02–03, RS05, F30

1. Trace `recoveryDestination.ts`, `setRecoveryCopyDestination`, `recoveryCopy.ts#copyRecoverySet` and `recoveryJobs.ts#startRecoveryJob`. Provide an owner-only chooser with the current drive, available space, expected size and a simple reason for rejection. Resolve the canonical destination in trusted local code. Compare volume and physical device evidence with the source storage. Reject a recursive, unsafe or wrong-site target. Treat unknown device independence as unverified. Do not claim a separate partition or alias protects against loss of the PC.
2. Persist the approved device identity, scoped destination and policy with protected configuration. Bind each copy to the original authenticated base, required archive range, destination identity and content digest. Preserve `independent_device_verified` and `restore_verified` as separate fields that start false. A verified byte copy alone cannot set restore success. Never include the recovery key in the backup payload.
3. Durably record local completion before attempting the second copy. Copy to a unique temporary location on the selected volume, verify identity again before finalize, check every expected component and digest, finish atomically where supported and read back the completed manifest. Persist separate receipts and expose partial success. Retain earlier good copies when interrupted. On unknown completion inspect that exact destination before retrying.
4. Subscribe to local drive arrival where supported, or recheck on a bounded service schedule and manual Retry. Match only the approved target by trusted identity. Revalidate ownership, write access, available space and missing components. Coalesce reconnects and resume only outstanding approved work with the original identity. Ask before changing a destination. Never write to whichever removable drive appears first.

**Prove the following before closing RS06**

- **RS06-A** Remove the selected drive after local completion, reconnect with a new letter and duplicate the arrival signal. Expect “Saved on this PC. Connect your backup drive.” followed by one verified copy with the original base.
- **RS06-B** Mount an unrelated disk under the previous letter, choose another partition on the same disk and use an unknown virtual volume. No automatic write to a replacement or unearned independence badge.
- **RS06-C** Corrupt one copied component, fail a rename and restart after a successful finalize with lost acknowledgement. Keep the old copy, detect damaged artifacts and reuse verified receipts without making a second base.

<a id="rs07"></a>
### RS07 · Make the offline recovery kit usable before disaster

**P0 · M · high** · Coordinate with RS01, RS03, RS06, F30

1. Move owner key preparation into the drive setup checklist while keeping keys independent. Trace `adminExportRecoveryKeys`, `recovery.ts#exportRecoveryKeys` and `unlockRecoveryKeys`. Explain that the encrypted backup and the separate means to unlock it are both needed. Require the existing local permission, current owner where applicable, explicit audited confirmation, strong passphrase rules and a supported secure save destination distinct from the backup. Show the difference between exporting and testing.
2. After save offer “Check my recovery key”. Reopen the selected saved file by user action and verify format, limits, local authority/key identity, ability to decrypt a disposable challenge or the intended artifact under the existing trusted mechanism, and compatibility with the selected base. Do this in the trusted process. Store only nonsecret proof of the check and applicable key generation. Safe cancellation leaves check pending. Do not echo the secret or claim secure separate storage merely because the user ticked a box.
3. Inventory the actual kit required by `stageOfflineRecoveryCandidate`. Include matching encrypted content, required archive range, compatible installer/version instructions, authenticated manifest, applicable local assets and the separately held key. Identify any missing component explicitly. Do not promise a complete recovery from sales reports, a journal alone or an incomplete cloud point. Test on an isolated replacement machine with internet denied.
4. On key rotation, changed scope or restored host re-evaluate kit coverage. Keep recovery paths for older required sets. Never silently replace a key or delete the last usable generation. Show safe owner guidance for missing key, wrong passphrase and damaged file. Clear secret UI and process buffers as supported. Never log file contents, passphrases or one-time material.

**Prove the following before closing RS07**

- **RS07-A** Export then cancel verification. Status reads saved, check pending. Reopen the correct key and verify against the matching artifact with no long-lived plaintext or backup co-location.
- **RS07-B** Use another Bar's key, wrong passphrase, missing archive segment and an older key generation. Each fails with a specific safe reason and leaves prior evidence intact.
- **RS07-C** Start a clean disposable replacement without internet or the original PC using only the documented kit. Prove the selected recovery boundary, assets and a usable local authority before counting the kit as tested.

<a id="rs08"></a>
### RS08 · Test recovery in isolation without affecting sales

**P0 · L · high** · Coordinate with RS02–03, RS05, RS07, B12

1. Drive `adminVerifyRecoveryPoint` from authenticated compatible bases. Suggest the newest eligible base and target inside verified continuous archive coverage. Keep manual point selection in Advanced with explicit zone, offset and validation for invalid, ambiguous, missing or future times. Convert once to an instant and show the intended local date before confirming. Block unsupported targets before dispatch. Never describe the test as replacing current data.
2. Use `recovery.ts#runPointInTimeDrill` with its own unique data directory, port, runtime, identity and explicit isolation checks. Deny live data paths and live connections. Disable business effects, replication, Cloud Sync, exports, notices, printers and outward network from the clone. Restrict the drill identity. Fail closed on isolation uncertainty. No changes to the live ledger, authority epoch, queue or activation.
3. Run the first owner-requested test locally. Offer bounded unattended checks after setup using a narrow service job only when compatible with protected key access and operator policy. Never retain a passphrase to enable automation. If interactive unlock is necessary, schedule an owner reminder instead. Require idle capacity, service lock, power, clock, scratch space and no conflicting job. Defer during sales pressure and resume at the next eligible window with one job ID. Preserve last successful evidence through failures.
4. Verify database startup, actual reached boundary, business identity and scoped invariant samples including sales/payments, stock, accounts, open shift and outstanding replay IDs. Write a dated receipt with target, actual reached time, applicable transaction position, source ID/digest and cleanup result. Keep partial or unknown outcomes explicit. Stop only the job's own process and clean only verified job scratch. Expose the failure stage and safe retry.

**Prove the following before closing RS08**

- **RS08-A** Exercise a valid point, an archive gap, missing base, wrong major, duplicated local hour and future target. Only a compatible target with an explicit instant reaches the verifier.
- **RS08-B** Run during a busy shift, on low disk, without unattended key access and on a quiet eligible main PC. Verify deferral reasons and one isolated run with zero live or remote effects.
- **RS08-C** Stop the drill after startup, restart and simulate cleanup failure. Preserve the last valid proof, report incomplete cleanup and prove the running live server and previous backups were untouched.

<a id="rs09"></a>
### RS09 · Automate safe follow-up and give signed-out users a route to help

**P1 · M · medium** · Coordinate with RS02–04, RS05, R16, W06

1. In `HposSystemHealth.jsx` rationalize the visible 15-second retries and focus refresh. Share one in-flight read per scope. On a real completion invalidate the affected local projection and reload once. Stop on hidden view, permission denial, unsupported version, permanent invalid input or logout. Back off transient service failures with jitter and a cap. Offer one explicit recheck. No remote connectivity probe or automatic mutation on navigation.
2. Key each issue by business, authority generation, source, cause and affected device or job. Keep first seen, last verified, next action and severity. Resolve only from matching positive evidence. Collapse dependent messages under a single cause. Allow deferral of noncritical setup advice to an owner review. A confirmed risk to the ability to trade, unreconciled money or unsafe replacement keeps its existing hard guard. A disconnected backup drive or deferred registration alone never blocks Sell.
3. In `DatabaseRecoveryPanel.jsx` and Welcome provide local service connection, expected paired PC, available disk and safe reconnect checks even when sign-in fails. Distinguish machine unreachable, service starting, disk issue, permission refusal, expired session and recovery required. Do not instruct a locked-out person to enter an inaccessible owner page. Preserve all local files, baskets, pairing and journals. Provide offline guidance and a safe reference.
4. Generate an allowlisted, versioned local diagnostic summary with product and build, role category if allowed, last successful stage and time, sanitized reason code, correlation reference and next step. Preview locally before explicit save or copy. Signed-out output is more limited. Exclude personal, sales, device secret, raw path, credential, key and operation body data. Never auto-send to support. Staff handoff contains no elevated link or capability.

**Prove the following before closing RS09**

- **RS09-A** Open and close health repeatedly while the host is unreachable, then restore it. Observe one bounded retry stream, no background loops on hidden views, one issue and automatic resolution on verified success.
- **RS09-B** Remove the backup drive during a sale and simulate a missing licence sync separately. The bartender completes the locally authorized sale without a setup modal. Real authority fencing still blocks an unsafe sale.
- **RS09-C** Cold start with the service down and no session. Reach a meaningful offline diagnosis and export a redacted reference without accessing the workspace, leaking secrets or attempting internet.

<a id="rs10"></a>
### RS10 · Guide incidents and preserve each till before export

**P0 · L · high** · Coordinate with RS00, RS02–03, RS09, F30, R18

1. Use a single offline incident entry from Welcome and Health with four plain choices. “Cannot connect” offers local reachability, service and clean reconnect. “A record is missing” starts scoped search by trading date, filters, receipt, pending operations and last confirmed local activity. “Moving to another PC” opens planned handover. “PC failed, lost or stolen” offers replacement and preservation. A fifth contextual link handles an existing standby. Never start restore from a failed search, network outage, bad password or delayed owner report.
2. On the affected till display device and Bar identity, last local receipt, unconfirmed work count, current pairing and whether writes will stop. Separate an inspection-only signed redacted journal from a replayable encrypted operations package. Use `exportTillJournal` and `exportRecoveryOperations` for their intended purpose. Check the actual available mechanism per client. Require the correct actor, reason, device and candidate. A live permission denial must not select offline authority fallback.
3. For genuinely inaccessible host recovery validate the owner bundle and passphrase, candidate identity, original authority scope and required candidate-issued fresh one-use challenge. Verify signed completion and post-fence high-water mark per device. Do not treat pre-fence files or legacy evidence without required freshness as final coverage. Never silently freeze a till. Explain impact and get explicit confirmation before the first irreversible step. Where the existing contract returns a one-time key, require separate secure capture and check before leaving. Provide the documented interrupted-export route.
4. Inventory modern and Legacy tills, stable IDs, pending and ambiguous payments, journals and device checkpoints. Preserve sequence ranges, original payload digests and receipt references. Import only authenticated compatible evidence into candidate staging. Never reset a queue, infer a missing till is empty, re-pair, duplicate a customer payment or post a journal summary as a sale. Missing proof keeps reconciliation open with a named missing device and safe help.

**Prove the following before closing RS10**

- **RS10-A** Find a receipt hidden by date filters and a sale still pending on one till. Both guide to inspection without prompting a restore or changing the ledger.
- **RS10-B** Simulate a 403 from a working host, a real outage, wrong candidate, replayed challenge and user cancellation. No offline privilege escalation, unexpected export, data loss or unrequested freeze.
- **RS10-C** Use two modern tills and a Legacy till with ambiguous payments. A redacted journal, stale checkpoint or omitted device cannot close the reconciliation requirement. Preserve every original operation and payment ID.

<a id="rs11"></a>
### RS11 · Separate planned handover, standby and true replacement

**P0 · XL · critical** · Coordinate with RS06–10, B12, F30, CC21

1. In `BarRecoveryPanel.tsx` show standby only after explicit setup intent or verified configuration. Distinguish absent, enrolling with evidence, enrolled, catching up, ready for controlled handover, cut off and unknown. Display actual enrolled machine and verified lag when permitted. A paired sales till is never a standby. Remove the unusable force form from normal screens. Preserve service-side forced promotion denial. An owner declaration or unreachable network is insufficient to fence a writer.
2. For a planned move use the existing controlled handover or switchover path only where supported. Preflight both builds, destination empty or appropriate isolated state, permissions, compatible database, free space, custody of keys and complete manifests. Quiesce old writes through the supported mechanism, prove the final archive or replication barrier and old-writer fence, then verify the candidate's replay boundary. Do not extrapolate standby readiness to replacement readiness.
3. From `BarReplacementRestoreWizard.jsx` use local off-computer kit by default. Authorised Cloud Sync recovery is separately enabled in RS17. Trace `operations/recoveryReplacement.ts` from `stageOfflineRecoveryCandidate` through isolated startup, `verifyOfflineFenceProof`, freshness challenges, `prepareOfflineRecoveryCandidateReconciliation` and `activateOfflineRecoveryCandidate`. Persist stage, candidate ID, signed receipts, source generation, target boundary and missing dependencies. Resume from verified facts after reboot. Never apply an isolated drill to live data.
4. Compare every required device's post-fence evidence and queued IDs to receipts under authoritative contracts. Show counts of matched, pending, conflicting, failed and missing plus exact time coverage and any loss interval. Check assets, original financial and stock effects, open shifts, role mappings, audit, grants and cloud outbox. Keep writes blocked on unproved fence, missing required device coverage or unresolved critical conflicts. No automatic promotion, force bypass or unrecorded acceptance of loss.
5. Only after verified activation of one new authority permit `BarReplacementConnection.jsx` to reconnect retained tills using the correct identity and newer generation. Keep old writer fenced even if it returns. Reconcile in the existing order and contracts, reread local balances, roles and settings, re-establish a valid scoped sync link when approved and prove an initial new backup. A post-activation fault requires forward recovery against the new generation. Never restore two active writers.

**Prove the following before closing RS11**

- **RS11-A** Move a healthy site and interrupt at quiescence, final archive position, activation commit and reconnection. Resume the correct phase with at most one writable authority. A lost activation reply never triggers another promotion.
- **RS11-B** Simulate a lost PC, network partition, lagging standby and returning old host. Only verified fence evidence and complete reconciliation allow activation. Unsupported takeover stays unavailable.
- **RS11-C** Restore the wrong business, a damaged kit and an incomplete journal set. Then restore the correct complete set entirely offline. Compare cash, stock, invoices, user roles, queued sales, entitlements and one confirmed operation per original ID.

<a id="rs12"></a>
### RS12 · Put every internet request behind a purpose-specific Cloud Sync boundary

**P0 · L · high** · Coordinate with RS00, B01–03, F42, R17–18

1. Map every caller before refactoring. Trace `config.ts` policy parsing, `server.ts` startup, `admin.ts`, `operations/cloudRecoveryServiceSession.ts`, recovery scheduler, reporting receiver, `src/main/bar-local/electronRuntime.js`, `src/preload/index.js`, renderer, Legacy, desktop reporting and PWA service worker. Inspect actual destinations, DNS, auth refresh, redirects, automatic retry and background effects. Inventory local loopback, authenticated LAN and supported local hardware separately.
2. Implement one shared policy decision contract with process-appropriate enforcement at each actual transport. Use a closed purpose enum for licence delivery, reporting and encrypted recovery plus tightly scoped setup/auth steps belonging to the chosen purpose. Enforce trusted product, mode, owner approval, scope, destination, allowed action, credentials, method and session lifecycle. Unknown purpose, malformed configuration, wrong host, practice and mismatched generation deny before any external request. Never expose an arbitrary URL, RPC name or general fetch through IPC.
3. Keep `offline` restrictive and `reporting_only` limited to its current intended purpose. Support a narrow versioned Cloud Sync policy for owner-authorized purposes. A legacy `full` value never grants blanket egress or new consent. Migrate existing proven settings individually, preserve saved destinations and queue state, and require owner action for any expansion. If an administered policy locks internet off, show the local alternatives and who can change it. Do not silently flip a setting to full at sign-up.
4. In `admin.ts` move the effective policy guard before any `getVerifiedOwnerSession` call that could refresh over the network. In the session provider and send adapter check again immediately before each request or retry. The existing ordering is a risk to measure, not proof of observed traffic. Disable renderer-created auth clients, external probes, direct licence timers, mail, remote assets, updates and hidden fallbacks outside the scoped worker. Block remote redirects or reauthorize each allowed target explicitly.
5. On disable, policy change, revoke or profile switch stop scheduling, cancel outstanding transport where possible and ignore stale responses. Persist unknown outcomes for later reconciliation with the same IDs. Keep local verification, signed file import, backups, reporting from saved data and offline kit restore independent of external availability. Enforce equivalent purpose checks on both reporting apps and dirty-start/upgrade paths.

**Prove the following before closing RS12**

- **RS12-A** Instrument browser, main process, service and child processes on a connected network with Sync off. Provision, sign in, sell, change staff, run an add-on, back up, test, use Welcome and exit. Expect zero attempted external lookups, token refreshes, fetches, sockets or probes attributable to the app.
- **RS12-B** Use an expired saved owner session under offline and reporting-only policies. Invoke manual refresh, automatic checks, upload, redirect and focus. Denied paths must create zero external calls, including auth renewal.
- **RS12-C** Enable only licence sync, change policy during a delayed send and restart. Observe only approved account and licence operations, no reporting or backup transfer, no stale installation and a recoverable original receipt.

<a id="rs13"></a>
### RS13 · Make Cloud Sync registration the first recommended owner step

**P0 · M · high** · Coordinate with RS12, R01, R17–18, B01

1. Place the owner task directly after local business and owner setup in `BarMainServerSetupWizard.jsx`, replacing the cloud-recovery-only handoff around 259–261. Also surface the same local task on first eligible owner visit after upgrade, in `HposSetupReadiness`, `HposManageHub`, Subscription & Access, and the recovery summary. Use one shared controller and native route appropriate to the current shell. Retain old deep links into the relevant tab. Avoid separate account wizards and extra password prompts.
2. Use “Connect Cloud Sync” and “Receive your licence and purchased add-ons on this Bar. You can keep selling offline within your current access.” Make Create account and Sign in easy to find. Offer Continue offline and Import signed licence file on the same screen. Explain what is sent for linking, what is still local, and whether reporting or encrypted recovery has been selected. Display the actual business and local Main Server identity before linking. Do not require staff, tills or each new device to register.
3. Show the recommendation to every eligible customer business including paid, trial, offline-first and upgraded installations. Deduplicate by durable business identity. Before approval show a local explanation with no external request. Each explicit setup/auth action must pass RS12. Never create accounts automatically, infer consent from Next or require agreement to upload trading or recovery data as a condition of licence delivery.
4. Persist onboarding stage locally by business, owner link and authority generation with last successful step, next action, last attempt, nonsecret issue code and defer information. Preserve valid completed links. Defer keeps one visible, resumable owner setup task. Suppress repeated popups and do not interrupt sales, clock-in, cash-up or staff switching. Respect a deliberate disabled policy. Reopening manually must work offline. Re-evaluate from receipts after reinstall or host replacement without silently creating a new link.
5. Use the explicit progress states in this chapter. Keep “Account linked” visible through an assignment or installation failure. Show “Check licence again” once authenticated, supported and policy-approved. Display last confirmed licence date, actual offline validity and source. Give a precise owner action for expired or unassigned access. No fake permanent rights or out-of-policy extension.

**Prove the following before closing RS13**

- **RS13-A** Install without internet, create the local owner, defer and finish products, staff, shift and a sale under valid access. Reopen as bartender, then owner. Only the owner sees the unfinished task and it resumes without lost setup.
- **RS13-B** Upgrade a linked paid site, a never-linked site, a trial and a locked-down offline site. Keep links, policies and current access. Each eligible owner has one meaningful next step with no duplicate account or consent screen.
- **RS13-C** On a new Bar with no sales choose licence delivery only. Complete account and business linking and obtain the purchased rights without activating reporting, encrypted backup or a first sale.

<a id="rs14"></a>
### RS14 · Verify the owner and bind the correct business exactly once

**P0 · L · high** · Coordinate with RS12–13, B01, CC08, CC12

1. Refactor `BarRecoveryPanel.tsx` account actions near 629–798 into the shared setup controller. Reuse existing verified account and owner-link protocols in `supabase/functions/bar-recovery-v1/index.ts`. Inspect the recovery-specific side effects of every step before using it for licence-only signup. If it would enable backups, extract a minimal shared identity and business-link function first. Preserve existing link compatibility. Never create a second customer record or a second licence identity to fix a mismatch.
2. Model create account, sign in, pending email verification, enter code, resend with cooldown, recover account, session expired, switch account and existing link. Use the configured supported verification mechanism through Cloud Sync. Provide accurate instructions for offline and delayed verification. Do not persist credentials, raw tokens or verification codes in renderer storage. Keep secure session material in the trusted existing protected store scoped to the approved purpose, Bar, owner and device. Use a bounded, short-lived setup authorization before the account is linked.
3. Require a verified local owner or current supported owner process, valid remote owner identity and explicit business verification. Reuse `bar_recovery_begin_owner_link_v1` and `bar_recovery_complete_owner_link_v1` with the existing signed proof and permit checks. Bind scope to immutable business ID, product, current authority and generation. Verify the intended hosted tenant mapping. A matching email, display name or manually entered ID alone cannot attach an account. Handle no matching assignment, existing different owner and conflicting business by safe review. Never auto-transfer.
4. Serialize setup per business. On a lost response read the authoritative link using the same user and business before considering another attempt. Resume at the first unconfirmed step. A completed link dispatches a separate licence check immediately under RS15–16. Never swallow the result in the link catch handler. Keep the linked state if grant retrieval fails. Sign out, pause this purpose, revoke a saved session and transfer ownership are separate actions with explicit impact. Local disable is immediate. A remote revoke pending reconnection remains visibly pending with no hidden traffic while disabled.

**Prove the following before closing RS14**

- **RS14-A** Exercise new signup and returning owner with expired code, resend, delayed confirmation, lost link reply and restart. One verified link results. The next screen shows the actual licence outcome.
- **RS14-B** Use an unverified email, another Bar with the same name, revoked owner, stale authority or staff session. No account takeover, cross-business grant, backup authorization or customer disclosure occurs.
- **RS14-C** Link successfully, fail the first licence request, then resume. Only the licence stage repeats. Sign out locally offline and confirm the UI distinguishes stopped local use from remote revocation still awaiting an authorized sync.

<a id="rs15"></a>
### RS15 · Deliver the assigned licence deterministically through Cloud Sync

**P0 · XL · critical** · Coordinate with RS12–14, F09, F15, CC12–13

1. Keep the delivery independent of the sales outbox and encrypted backup queue. In the trusted sync coordinator create one durable licence check on verified link, authorized Sync now, approved renewal due or eligible retry. Persist a stable delivery ID, canonical request digest, verified scope, supported feature schema and acknowledged revision before sending. Normalize supported keys by the real contract. Coalesce concurrent triggers. Preserve identical inputs after timeouts. No first sale, reporting enrolment, backup upload or add-on activation is required.
2. Trace the strict action validators, `syncEntitlementGrant`, `signAndPublishGrant` and separate `load_entitlement_grant` branch in `supabase/functions/bar-recovery-v1/index.ts`. The existing publisher already reuses a document for the same version and content. The sync caller supplies `Date.now()`, which can generate another version for an unchanged retry. Preserve existing exact replay and conflict checks. Inspect latest Supabase migrations and every issuer before changing allocation. Never let clients choose the hosted version.
3. Keep the old endpoint shape for compatible clients. Introduce a versioned licence sync action with an explicit allowlist for existing scope, supported features, stable delivery ID and known installed identity if needed. Update strict field validation, local adapter, Edge dispatch, RPC types and contract tests together. Keep the older local empty-body refresh API compatible. Generate the request ID in the trusted coordinator, not caller-supplied business fields. Bind the owner link and approved current authority generation server-side before issuing anything.
4. Use one transactionally consistent hosted entitlement decision. Check verified linked user, current business, `hospitality-pos` product and Bar profile, authority generation, active entitlement, overrides, catalogue revision, effective features, full prerequisite closure including Accounting and Stock, client compatibility and lease. A missing or incomplete source, corrupt graph, unknown lease or stale decision is unavailable. Distinguish an explicitly valid base licence with zero purchased add-ons from a failed read. Unsupported purchased features require clear compatibility guidance. Never silently remove features on a failed catalogue lookup.
5. Extend the existing publication ledger only where needed. Under a per-business/product serialization lock reserve or retrieve the delivery by scoped ID and request digest. Allocate from the authoritative existing version high-water mark shared with every issuer, including imported historical high values. Freeze the verified commercial revision, sorted effective feature set, lease, signer ID, issue instant and version. Keep numbers inside the current safe wire range. Use a unique constraint on identity and version. On new checks reuse the current unchanged valid document when the authoritative terms and compatibility permit. Never renew a dated term by retrying.
6. If signing is external to the transaction, sign only the frozen immutable payload in the trusted Edge environment. Finalize with a compare-and-set against the reservation and still-current authority/decision. Return the exact winning stored document. A superseded decision or revoked link cannot be newly installed from a stale retry. Handle changed content for an existing ID as a conflict. Distinguish a confirmed obsolete request from an unknown commit before issuing a new check. Keep credentials and signing material off all customer clients. Validate ACLs and cross-tenant denial on a disposable receiver.

**Prove the following before closing RS15**

- **RS15-A** Drop the response after publication, advance the clock and retry from two concurrent clients. The exact stored signed bytes, original issue instant, version and digest return for the same request. One publication and one eventual local effect.
- **RS15-B** Test the wrong product, wrong owner, stale generation, reused ID with altered body, partial catalogue, unavailable signer and revocation during signing. No unauthorized or accidental downgrade grant. A valid base-only licence succeeds.
- **RS15-C** Change an approved assignment, dependency, lease and override separately. A valid revision receives a safe higher version once. An unchanged check cannot grant another lease. A stale signed response cannot roll the installation back.

<a id="rs16"></a>
### RS16 · Install, read back and explain local access without re-enabling add-ons

**P0 · L · critical** · Coordinate with RS12–15, B01, F09, F15, R17, CC12

1. Reuse `src/preload/index.js`, `src/main/bar-local/electronRuntime.js`, `src/main/bar-local/client.js` and `services/bar-local/src/admin.ts` for manual sync and signed file import. Retain loopback, admin capability, local owner, business, device, write authority, actor and epoch checks. Revalidate after asynchronous retrieval. No renderer-supplied grant can bypass signature and scope verification. An offline file import needs no cloud account or remote call.
2. Funnel both routes through `operations/entitlementGrants.ts#activateEntitlementGrant` and the latest effective `bar_local.service_install_signed_entitlement`. Inspect 0240 and superseding migrations. Reuse verified canonical signature/digest, allowed keys and features, business, version, issued and expiry instants. Preserve transaction locking, original owner checks, immutable installation history, signer separation from the export key and exact replay. No direct table writes, second installer, obsolete writer or broad role grants.
3. Require a confirmed matching local version and non-null canonical digest after an accepted new install, plus scope, terms and projected effective access. Treat missing digest on legacy state as a compatibility investigation and controlled migration, never automatic success or destructive reset. If commit succeeds but reply is lost, query the installation receipt and current state first. A later verified version requires explicit reconciliation with history. Never downgrade it or manufacture another delivery ID.
4. Replace `LocalBarHposShell.jsx`'s staff-login/localStorage daily effect with the approved scoped sync coordinator. Avoid background authority escalation. Run installation automatically during an eligible verified owner sync. If an owner-only step cannot run, mark “Owner confirmation needed” and resume on the next authorized owner session. Without an approved, narrow unattended contract no fake session, cached owner PIN or elevation of a bartender is allowed. Use a durable per-business schedule and bounded retries, respecting policy, lease and clock uncertainty.
5. On confirmed install invalidate and re-read both `readLicense` and `refreshLocalBootstrap`, menu and role gates, Subscription & Access, setup and active local till capabilities. Avoid stale frames across role changes. Verify the existing Settings refresh and file handlers use the same results. On a refresh failure keep the last verified state only within its original terms. If activation succeeded but the screen failed to refresh, show “Licence installed. Refresh this screen.” without reissuing.
6. Show the independent outcomes purchased, installed, owner enabled, prerequisites, role permitted and feature available. A newly delivered licence must never automatically reverse an explicit owner disable. Preserve intentional settings across upgrades, expiry, reactivation and restart. Repair the separate Accounting UI/workflow gates under the add-on chapter. No universal unlock, hidden support switch, or data deletion on loss of eligibility. Preserve history and current safe completion or read-only rules for in-flight work.

**Prove the following before closing RS16**

- **RS16-A** From a base install receive Stock and Accounting, open the relevant local screens under the correct role, disable Accounting as owner and sync again. It stays off. Re-enable offline while eligible. A bartender cannot self-enable and all posted history remains intact.
- **RS16-B** Import a signed file offline, repeat it through Sync, then deliver a lower version and a same-version conflict. Confirm one installation, unchanged export key, preserved audit, no duplicate seed and explicit conflicting outcomes.
- **RS16-C** Lose the response after local commit, fail projection refresh and restart as staff. Read back the installed version and digest, retain original validity and show the owner exactly what remains. No second installation or privileged staff action.

<a id="rs17"></a>
### RS17 · Keep cloud backup, licence receipt and reporting independently visible

**P0 · L · high** · Coordinate with RS03, RS11–14, RS16, R18, F10

1. Use one owner Cloud Sync page with separate purpose rows, permissions, explanations, last attempts, last confirmations, next due, failures and per-purpose controls. Show the actual selected business, account status and Manage in every state. Registration may complete before licence delivery. Licence receipt may complete before any data is uploaded. Include an explicit scope summary before enabling each additional category and a way to stop it without erasing unrelated rights or evidence.
2. Refactor `BarRecoveryPanel.tsx` cloud status mapping around 231–247, upload action near 799 and branch near 1085–1168. Distinguish disabled, setup unfinished, unlinked, linked with no point, queued, transferring, uploaded awaiting confirmation, confirmed, stale with last date, blocked and unavailable. Surface error, safe reference, progress and allowed retry beside the initiating button even when details are closed. Keep setup and Manage reachable with an active upload button. Never map an old point to first backup pending.
3. Trace `cloudRecoveryScheduler.ts`, `cloudRecoveryTransfer.ts`, `cloudRecoveryCollector.ts`, `cloudRecoveryAssetInventory.ts`, `deviceRecoveryCheckpoint.ts` and service session handling. Only start the approved encrypted recovery pipeline through RS12. Preserve encrypted content, complete manifest, assets, required device coverage, cutoff, stable package ID and verified receipt. Distinguish stored upload from a proven recovery point and an actual successful test. Unattended transfer requires separately approved credentials and scope. Missing checkpoints, disabled devices or missing keys need explicit guidance.
4. Do not change `LocalBarReportingSetup.jsx` into evidence of receipt of an entitlement. Its current completed-sales configuration and `operations/cloudSync.ts` reporting outbox have their own scope. Implement the R18 field matrix for authorized desktop and mobile reporting. Require contiguous verified receiver acknowledgements, signed source identity, replay safety, local projection validation and last confirmed watermark per data category. Missing or out-of-scope views stay unavailable. Preserve local reporting and sales while sync is down.
5. In replacement setup isolate optional authorized download from offline-kit restore. Use the same purpose gate and verified business, approved candidate and artifact checks before materialization. Joining, disabling or retrying one purpose never silently enables another. No success indicator combines unrelated results. A stalled backup may not starve a licence check or ordered reporting batch.

**Prove the following before closing RS17**

- **RS17-A** Link a new owner account and sync a licence with both upload purposes disabled. Then confirm reporting only while backup is stale. The screen shows three independent truths with correct dates and no unexpected data transfer.
- **RS17-B** Close details, reject a manual upload, drop an acknowledgement and reopen. Failure is visible at the action, Manage remains accessible and retry reuses the original identity. An incomplete checkpoint cannot yield a verified restore.
- **RS17-C** Interrupt a confirmed sales batch and an encrypted transfer independently. Validate one financial effect, accurate desktop and mobile offline data, independent purpose watermarks and a working offline replacement path.

<a id="rs18"></a>
### RS18 · Let the owner and authorized support resolve missing access

**P1 · M · high** · Coordinate with RS13–17, CC08, CC12–13, CC21

1. On the owner page provide a receipt for each stage with safe status, actual time, next action and reference. Distinguish account pending, business mismatch, no active assignment, expired lease, update available, incompatible build, invalid signature, install pending owner, installed but disabled, prerequisite missing, restricted role and unknown. Display only evidence supportable by this device. Allow a local redacted summary and the approved Check again action.
2. In Command Central reuse the existing customer workspace and subscription workflow under CC08, CC12, CC13 and CC21. Display assignment and hosted publication from authorized hosted evidence. Display local receipt only after a separately authorized minimal delivery acknowledgment through Cloud Sync. If unsupported, disabled or disconnected, say “Installation not confirmed” with last known date. Never label a disconnected customer inactive, unprotected or unlicensed solely from silence. Never pretend the support operator can query a disconnected PC.
3. For a new acknowledgment define a versioned minimal contract with scoped delivery reference, business and permitted authority identity, version, outcome, safe reason and timestamps. Verify source, purpose and scope server-side. Idempotently record one matching acknowledgment. Exclude raw grants, journals, financial rows, device secrets and unrelated telemetry. Explain any data sent before approval. If delivery is successful locally and acknowledgment fails, queue only that receipt. No rollback of a valid install.
4. Provide a guided checklist for the actual break point, a safe case reference and offline instructions the owner can follow. Do not create a second entitlement editor, independent billing decision, automatic outreach, direct remote-control path or automatic owner override. Record privileged actions through existing audit and permission gates. A commercial change becomes effective on a disconnected Bar only after supported signed delivery and local verification.

**Prove the following before closing RS18**

- **RS18-A** Assign an add-on while the customer is offline. Support sees assigned and local outcome unknown. The owner later syncs, verifies installation and retains an intentional local disable. No remote activation occurs.
- **RS18-B** Fail the acknowledgment after verified install, retry it and send an older receipt. Local rights persist, support shows only valid scoped evidence and a late event cannot regress a newer result.
- **RS18-C** Attempt support access across customer boundaries and compare staff, owner and support exports. Only allowed fields and actions appear. No automatic upload, business details or secrets enter the signed-out summary.

<a id="rs19"></a>
### RS19 · Qualify upgrades, mixed builds and rollback before enabling new behavior

**P0 · L · critical** · Coordinate with RS01–18, B12, B20, R18, CC25

1. Read the latest migrations, ACLs, receiver schemas and shipped client versions again. The source inspection included local migrations through 0256. That is a locator only. Compare clean and in-place upgraded effective schemas. Use new forward migrations after the actual current tip. Reuse existing job and publication stores where possible. When schema changes are necessary, add nullable compatibility fields or side tables first, then validate data and add constraints after proof. Never rewrite a previously applied migration.
2. Sequence changes by contract. First land compatible reads and enforcement with features off, then storage and receiver compatibility, service and bridge, then owner flows and automatic jobs. Gate new behaviour on verified protocol support. Keep old pending jobs, old signed files, version history, report queues, installed trust, recovery destinations and current offline authorization usable. Never downgrade security when a new endpoint is unavailable. Provide explicit supported local alternatives.
3. Exercise power loss at every durable boundary. Compare stable identities and exact financial and inventory effects before and after replay. Test local Main Server, modern desktop, separate Legacy queues, cloud receiver and authorized offline reporting clients. Verify wrong owner, wrong Bar, idle session, revoked role, partitions, low space, incomplete update, old Windows task, timezone shift, expired credentials, no internet and a returning old host. Report unknown states independently.
4. Roll back the presentation and disable new scheduling or sync purposes without disabling verified existing local protection, erasing pending records or reverting a promoted authority. Preserve additive schema, authority fencing, installation and audit history. If an older binary cannot safely interpret a new authority, queue, policy or grant, prevent that downgrade and use the compatible forward repair. Keep internet blocked if the old client cannot enforce the approved policy.

**Prove the following before closing RS19**

- **RS19-A** Perform a fresh install and an upgrade carrying an unresolved job, old-format grant, custom drive, partial sale and mixed Legacy queue. Compare data, settings and permissions before and after with no unexpected external traffic.
- **RS19-B** Simulate old receiver, new service and old client combinations. Unsupported steps display precise guidance, existing supported local paths still work and no broad network fallback or duplicate writer appears.
- **RS19-C** Roll back after licence publication, after local installation and after replacement activation separately. Keep publication and installation evidence, one writer, all original IDs and no invisible pending financial work.

<a id="rs20"></a>
### RS20 · Finish customer guides, evidence and the release decision

**P0 · M · high** · Coordinate with RS00–19, B20, R20, CC25

1. Map every card and acceptance case to the existing checkout trackers. Store exact builds, schema identity, authorization conditions, fixture IDs, commands, dated outcomes, screenshots, trace summaries, rollback results and unresolved assumptions. Keep sensitive records out of attachments. Preserve existing red or partial statuses. A passed source test, demo or chapter cannot by itself close an installed recovery or licence gate.
2. Follow `docs/bar-manual/maintenance.md` and `docs/bar-manual/document-manifest.json`. Update the approved Bar manual, affected quick-start, screenshots, evidence and checksums in the same implementation change. Include first owner registration and deferral, licence versus uploads, importing a supported file, separate drive and key, test restore, safe signed-out help, failure, migration and reconnection. Keep signing, deployment, Accounting activation internals and unrelated products out of customer guides.
3. Verify the packaged `hospitality-pos` app opens and saves both approved guides offline for an ordinary authenticated Bar user. Test that signed-out emergency help itself is packaged and available without navigation into a broken workspace. Run usability checks on the actual build with a new owner, manager and bartender sharing equipment. Capture the exact point where each user hesitates or needs specialist help and repair it before declaring the affected path usable.
4. Update PROJECT_STATE.md only for the actual implementation's material changes and evidence. List installed proof, independent receiver proof and authorized live deployment status separately. No deployment, live email, credential change, customer import, production installation, account creation or data migration is authorized by this plan. Hold each affected release if enforcement, rollback, guide availability, restore reliability or authoritative evidence is still unknown.

**Prove the following before closing RS20**

- **RS20-A** A first-time owner can describe when local data was saved, what survives a lost PC, how to get the purchased add-ons and how to postpone registration. A bartender can trade without seeing setup or secrets.
- **RS20-B** In the packaged app open and save both approved guides without internet as an ordinary staff member. Match checksums and screenshots, and reach safe help before sign-in.
- **RS20-C** Audit the 63 acceptance rows, existing regression evidence and rollback results. Every closure links to reproducible proof, deferred work remains deferred and unknown live state is explicit.

## Verification sequence and evidence contract

1. Before execution inspect the current root `package.json`, `services/bar-local/package.json`, `services/bar-local/scripts/run-suite.mjs`, current repository test setup and the master test matrix. Resolve the actual guarded database runner and confirm the selected clusters are disposable by recording their synthetic host, port and database identity. Use a new cluster for each destructive fixture. The service runner isolates physical recovery and planned replacement at the end because those cases can stop or alter their source cluster. Never point this suite at a normal installed service.
2. Reproduce the historical check from the repository root and keep its output. Add behavior coverage at the real bridge and packaged Electron level. These are source and build entry points found at review time, to be verified again before execution.

```powershell
node --test --test-concurrency=1 --test-reporter=tap tests/bar-local/backup-recovery-ui.test.mjs
npm.cmd run typecheck:bar-local-service
npm.cmd run bar-local:build
npm.cmd run build:hospitality-pos
```

3. Use the existing isolated database procedure before running `npm.cmd --prefix services/bar-local test`. Do not count skipped database tests as coverage. Exercise the following existing tests under `services/bar-local/tests/` and add missing behavior to their real owners. A listed filename indicates a starting point, not proof of current coverage.

| Cards | Regression starting points |
|---|---|
| RS00–04, RS09 | `api-recovery-reads.test.mjs`, `recovery-overhaul-rendered-smoke.test.mjs`, `database-recovery-rendered-smoke.test.mjs`, `recovery-jobs.test.mjs` |
| RS05–08 | `windows-backup-schedule.test.mjs`, `backup-schedule-health.test.mjs`, `recovery-space.test.mjs`, `recovery-keys.test.mjs`, `recovery-snapshot-security.test.mjs`, `db-physical-recovery.test.mjs` |
| RS10–11 | `api-provisioning-recovery.test.mjs`, `replacement-challenge.test.mjs`, `db-planned-replacement.test.mjs`, `db-recovery-after-state-change.test.mjs`, `admin-replication.test.mjs`, `replication-force-promote-gate.test.mjs` |
| RS12–18 | `api-entitlement-grant.test.mjs`, `db-entitlement-upgrade.test.mjs`, `api-cloud-sync.test.mjs`, `cloud-sync.test.mjs`, `local-bar-reporting-setup-rendered-smoke.test.mjs` |
| RS19–20 | Repeat the tests above on clean and upgrade fixtures and run the applicable original release gates. Include `tests/bar-local/replacement-proof.test.mjs`, `tests/bar-till-entitlements.test.mjs` and the real packaged cross-client checks. |

4. Add end-to-end tests for the policy before token renewal, new owner setup, real verified link, replay of grant publication and local install, optional reporting and backup scopes, receipt authorization, failure recovery and offline cached views. Use a private disposable Supabase-compatible test deployment under the project's existing authorized test procedure. Exercise Postgres authority, RPCs, permissions, Edge function and verifier together. Do not use live provider mail, real customer accounts or production signing secrets. If the target is unavailable, separate fixture results from the remaining hosted gate.
5. Capture before and after screenshots and accessible names for each supported state. Include new setup, already linked, paused, no assignment, expired, saved locally only, lost drive, backup stale, test pending, test passed, permission denied, signed out, low disk, interrupted export, old host returning and unreconciled tills. Repeat with keyboard, touch, high zoom and long names. Measure time to visible feedback on the supported slowest till and verify no render blocks waiting for a remote service.
6. For each case retain build and commit, dirty checkout delta, migration and receiver versions, fixture identity, actor, business and authority generation, policy and purpose, starting facts, exact interaction, expected and actual state, redacted traces and receipts, ledger or stock comparisons where applicable, screenshot, result, remaining risk and rollback. Do not include active secrets, customer records or raw grants.
7. A release decision needs independent evidence of local offline operation, zero out-of-policy egress, working owner registration and grant delivery, continued owner control, tested kit, safe recovery and reconnection, UI work, packaged guides and rollback. Show installed, receiver-tested and deployed states separately. Unavailable evidence stays open. Keep local Bar working with every new Cloud Sync purpose switched off.

**Manual impact of this document.** Planning and audit material alone change no customer-facing behavior. The implementation is customer-facing and RS20 applies before release. The archived local example uses fictional data. Its original recovery layout predates the licence-first Cloud Sync task. The written instructions above take precedence over the example.
