# Command Central release automation — internal rollout runbook

Last reviewed: 2026-12-04

**Status: local implementation, NOT deployed.** No production migration applied, no schedule activated, no GitHub publication, no real customer rollout. Production migration, schedule activation, GitHub publication, signed artifact publishing, and real customer rollout require explicit authorization. Deployment state is stated accurately; repository code is not proof of live state.

## Scope

Only the three **cloud Windows desktop** products + Command Central. Fixed, verified against `src/shared/productIdentity.js`, `apps/*/electron-builder.json`, `package.json` build, `apps/*/product.json`, and `PRODUCT_DEFINITIONS`, preserved exactly (appId / appDataName / feed unchanged):

| Product | Windows appId | userData | GitHub Releases repo | Windows manifest | installer |
|---|---|---|---|---|---|
| `lodge-camp` | `com.boroko.bookings` | `boroko-bookings` | `Rabafi/boroko-bookings-releases` | `latest.yml` | `Tsa-Bonno-LodgingOS-<v>-x64.exe` (NSIS) |
| `hotel` | `com.boroko.hotel` | `boroko-hotel` | `Rabafi/boroko-hotel-releases` | `latest.yml` | `Tsa-Bonno-HotelOS-<v>-x64.exe` |
| `hospitality-pos` | `com.boroko.hospitalitypos` | `boroko-hospitality-pos` | `Rabafi/boroko-hospitality-pos-releases` | `latest.yml` | `Tsa-Bonno-Restaurant-Bar-POS-<v>-x64.exe` |

Command Central ships inside those products (`AdminCentral` → `Releases` → App Versions).

**Excluded / verified isolated** (`src/shared/releases/releaseProducts.js` `EXCLUDED_DISTRIBUTION_PRODUCTS`, + regression test):
- **Local Bar** package maintenance (`src/main/bar-local/desktopUpdate*`, signed offline package, no hosted feed; local Bar never downloads an app release from GitHub; `isCloudWorkspaceActive` gate; `update:*` local branch untouched). No local-Bar schema change.
- **Legacy POS** (`legacy-pos`, appId `com.boroko.poslegacy`, separate feed `Rabafi/boroko-pos-legacy-releases`, Electron 22, its own queue/mesh). Untouched; still calls legacy read-only `app_check_product_update_availability`, NOT the new `app_check_product_release_authorization` or `app_release_apply_action`. Scope says Legacy POS does not join this path; it never uses `app_check_product_release_authorization`/`app_release_apply_action`. **Residual pre-existing note (not introduced here, not changed):** Legacy POS calls `app_check_product_update_availability('hospitality-pos',...)`, and cloud `hospitality-pos` rows share `product_id='hospitality-pos'`. A `update_available=true` would only make Legacy re-check its OWN `Rabafi/boroko-pos-legacy-releases` feed (no install from `Rabafi/boroko-hospitality-pos-releases`); not a silent install. Full app-id scoping for Legacy would require a coordinated Legacy change + already-installed migration and is explicitly out of scope.
- **Manager PWA** (web, no desktop updater feed).
- **Public booking site** (web).
- Any other workspace/property profile (`isCloudWorkspaceActive=false` → no cloud check).

## New server-authoritative contract

Migration `supabase/migrations/20261204100000_command_central_release_automation.sql` (apply after all earlier migrations, esp. `20260721153000`, `20260614160000`, `20260814080000`).

**app_release_products** — fixed per-product registry (appId/appDataName/fixed repo/manifest). Seeds the three products.

**app_releases** additions: `source`, `github_*`, `artifact_identity`, `artifact_fingerprint`, `previous_artifact_fingerprint`, `artifact_changed_at`, `artifact_size`, `trusted_sha512`, `trusted_sha256`, `manifest_path`, `verification_state` (`unverified|verified|failed|changed`), `verification`, `verified_at`, `approval_kind`, `approved_at`, `approved_by`, `approval_operation_id`, `paused_from`, `revision`, `version_major/minor/patch`, `github_prerelease`. `status` unchanged (`draft|rolling_out|full|paused|retired`); **default changed `rolling_out@0` → `draft`**. **DB-enforced unique `(product_id, version)`**. RLS unchanged.

**app_release_events** — append-only audit, **same transaction** as the change. Fields: product, version, actor_kind (`user|job|service`), actor_id, action, occurred_at, before_state, after_state, operation_id, detail. `app_release_events_operation_unique` on operation_id. No client writes; service-role read. Audit + mutation atomic.

**app_release_discovery_state** — per-product `last_attempt_at`, `last_success_at`, `last_error`, `consecutive_failures`, `last_run_id`, `last_release_count`.

### RPCs

- `app_release_discovery_reconcile(p_product_id, p_release, p_verification, p_actor_kind, p_actor_id, p_operation_id)` **service-role**. **Discovery only registers + verifies drafts.** Never `force_update`, never rollout, never approval, never starts. Canonical repo pinning (`p_release->>github_repo == product.repo_name`, owner too). Published + not draft + not prerelease + stable normalized semver + publication date. `INSERT ... ON CONFLICT DO NOTHING` + `SELECT ... FOR UPDATE`. **One draft even if scheduler + manual run concurrently.** **Rechecks preserve operator state, rollout_pct, approval + history.** Verified-published release is attached to an existing manual record **only after product+version match**, preserving history. **Changed artifact identity/metadata** (fingerprint change) → revoke approval (`status=draft`, clear approval, `previous_artifact_fingerprint`, `artifact_changed_at`, audit `artifact_changed`), stop offering, **require new review or republished version**; **ordinary notes edit preserves approval**. `app_release_record_discovery_check` service-role.
- `app_release_apply_action(p_product_id, p_version, p_action, p_rollout_pct, p_expected_revision, p_operation_id, p_actor_user_id, p_actor_kind, p_detail, p_expected_artifact_fingerprint)` **service-role**. Actions `approve_staged | approve_full | approve_artifact | pause | resume | set_rollout | retire`. **Valid transitions** + **verification required**. `approve_staged`: draft→rolling_out, 1..100. `approve_full`: draft→full OR rolling_out→full, 100. `approve_artifact`: re-approve a verified artifact on `full`/`rolling_out`/`paused`, **bound to `p_expected_artifact_fingerprint` == current `artifact_fingerprint`, rejecting stale revision or fingerprint; preserves rollout status + percentage + paused_from + approval_kind + paused; `retired` stays retired; rejects failed/absent verification; records before/after + actor + action + time in same transaction.** `set_rollout` rolling_out 0..100. `pause` rolling_out|full→paused. `resume` paused→prior **only when `approved_at` + `approved_artifact_fingerprint=artifact_fingerprint`; `APPROVAL_MISSING` otherwise (apply `approve_artifact` first)**. `retire`. **Cannot return to draft; cannot approve unverified; prerelease ineligible.** `SELECT FOR UPDATE` + `p_expected_revision` **optimistic concurrency**; `p_operation_id` **retry-safe + payload-scoped**: repeat with SAME product+version+action+operation payload replays recorded result no double-apply; reuse for a different request → `OPERATION_ID_CONFLICT`. **Actor from authenticated main process / server context; never a renderer field.** **Audit + mutation same transaction.** **Cannot approve a zero-percent draft.** 
- `app_check_product_release_authorization(p_product_id, p_current_version, p_device_id)` **anon+authenticated+service_role**, read-only. Replaces boolean gate. Returns `{ok, authorized, product_id, version, channel, status, rollout_pct, cohort_bucket, artifact{name,size,sha512,sha256,fingerprint}, github{owner,repo,tag,release_id}, canonical_base, force_update, min_version, reason}`. Only `product_id`, `channel='stable'`, `status in (rolling_out,full)`, `verification_state='verified'`, `artifact_fingerprint not null`, not prerelease. **Deterministic stable cohort** `app_release_cohort_bucket(device)=abs(hashtext(device)::bigint)%100 < rollout_pct`. `status='full'` always eligible. Unknown product/no candidate/not-newer/outside-cohort → not authorized.
- `app_release_get_events`, `app_release_get_discovery_state` service-role.
- **Legacy cutover:** `app_create_product_release` → always **draft**, rollout 0, never starts; `app_update_product_release` → routes to `app_release_apply_action`, cannot bypass verification/transitions, rejects `status=draft`, notes-only update preserved + audited; **old unscoped `app_update_release` retired (raises)**; `app_create_release` → unscoped draft (never eligible); `app_update_release`/`app_create_release` no longer granted to `authenticated`; `app_release_apply_action`/`app_release_discovery_reconcile` etc revoked from `public/anon/authenticated`, granted `service_role`. **Original `app_check_product_update_availability` (legacy boolean) unchanged** for Legacy POS; the new product gate is separate.

### Multi-version gate semantics

Stable only. `ordered` by `version_major/minor/patch` (semver) desc, `channel='stable'`. **Highest-semver `paused`/`retired` target stops new offers — including when an earlier release is also active.** No fallback to an earlier active record. **Zero-percent draft never eligible.** Paused `paused_from` preserves percentage + approval. A higher-semver **draft** does not block a lower active target. `app_check_product_release_authorization` picks the highest active + verified target; `version > current`; cohort; `full`→all. 

**Pause effect:** pause stops **new offers**. It does NOT roll back an already-downloaded update on a device, and it does NOT uninstall an already-installed newer version; a downloaded cached artifact is **revalidated before install** (paused/retired/artifact-changed/outage → deferred, not installed). Gate outage never unblocks. Already-installed versions keep running; they just get no further offer. A **retired**/paused newest target stops offers including for devices on an older version. **No downgrade** (`allowDowngrade=false`).

### Discovery & reconciliation

`src/shared/releases/releaseDiscovery.js`, `src/shared/releases/releaseVerification.js`, `src/main/releases/releaseDiscoveryService.js` `runReleaseDiscovery`. **Only the fixed repository** per product. Recent published releases, **bounded pagination** (`perPage`, `maxPages`, `maxReleases`). **Exact tag or version lookup** (`findReleaseByTagOrVersion`, `vX.Y.Z`/`X.Y.Z`, exact tag) for older releases. **Exclude drafts. Prereleases ineligible for stable.** Timeout (AbortController + `timeoutMs`), **rate-limit** (429 / 403 + `x-ratelimit-remaining=0` + `retry-after`, `RATE_LIMITED`, retryable), malformed data, bounded sizes, **independent per-product feeds** (`Promise.allSettled`). **Version normalization matches actual electron-updater semver** (`src/shared/releases/releaseVersion.js`, leading `v`, build-metadata drop, prerelease, `X.Y.Z` stable, `semver` ordering). 

**Unattended scheduler** working when Command Central is closed: `.github/workflows/release-discovery.yml`, `schedule: cron '*/30 * * * *'` + `workflow_dispatch`, `npm run release:discovery` → `scripts/release-discovery.mjs`. **Same discovery + reconciliation logic** as authorized **Check for releases**. Credentials server/CI only. **Manual recovery action** in Command Central: **Reconcile existing release** (+ exact tag/version) for releases published before this system was enabled → same verify + draft; **never auto-approves**. **Check for releases** = `admin:checkForReleases`.

### Enable & monitor schedule

1. Apply migration (order below). 
2. Create CI secrets `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, optional `RELEASE_DISCOVERY_GITHUB_TOKEN` (read access to the three release repos; never a client). 
3. Enable the `Release Discovery` workflow schedule (or run `workflow_dispatch`). Set `RELEASE_PRODUCTS`, `RELEASE_TAG_OR_VERSION`, `RELEASE_JOB_IDENTITY`, `RELEASE_RUN_ID` as needed. 
4. **Monitor:** per-product `app_release_discovery_state` (`last_attempt_at`, `last_success_at`, `last_error`, `consecutive_failures`), Command Central App Versions banner, `app_release_events` (`job` actor), workflow run logs (non-zero exit on any product failure). GitHub rate-limit/retry-after surfaced. 
5. Scheduler + manual check are safe to run concurrently (unique key + atomic reconcile + operation ids). 

## Artifact verification (what each check proves)

Real electron-builder Windows NSIS + **electron-updater 6.8.9** contract. Required assets: **`latest.yml`** + **Windows NSIS installer `.exe`**; `.exe.blockmap` optional (differential); fallback full download. `latest.yml` real schema `version`, `files[].url/sha512/size`, `path`, `sha512`, `releaseDate`, optional `stagingPercentage`(rejected→Command Central sole authority), `minimumSystemVersion`, `packages`. 

Validate: **repository** (fixed + `browser_download_url` in-repo + no external host), **tag**, **release status** published/not-draft/not-prerelease, **manifest version == release version**, **installer filenames**, **sizes** (manifest == GitHub authoritative == downloaded bytes), **digests**, **every path updater consumes** (no external URL, no `..`, no absolute, no backslash, no query/fragment, no whitespace, no cross-product artifact name, canonical base), bounded manifest parse (`MANIFEST_MAX_BYTES`, safe schema, `maxAliasCount`, `MANIFEST_MAX_FILES`), bounded metadata + **single bounded artifact download** (`maxArtifactBytes`). Download locations derived ONLY from fixed repo + tag (`https://github.com/<owner>/<repo>/releases/download/<tag>/<name>`). 

**Trusted checksum / bind approval to immutable pinned evidence** (`artifactFingerprint`, sha256 over canonical artifact evidence): fixed repo+tag+GitHub release id/node_id, manifest version/path, per-asset `{name,size,github_asset_id,node_id,state,updated_at,digest_sha256,manifest_sha512}`; **recomputed sha512 (and sha256) over the downloaded artifact**; manifest sha512; **GitHub authoritative asset `digest=sha256:...`** when published; GitHub asset `size`. **A filename or a manifest-declared hash alone does NOT prove installer authenticity.** Fingerprint excludes release notes (ordinary notes edit ≠ artifact change). **Preserve electron-updater Windows publisher/signature checks** (`verifyUpdateCodeSignature` not disabled); require a **signed** publisher build before real distribution. Approval binds to `verification_state='verified'` + `artifact_fingerprint`; updater re-authorizes + re-verifies. 

**Newly published builds** (this system enabled, signed pipeline): full verification incl. recomputed checksum + GitHub digest + manifest match. **Already-published releases lacking newer metadata** (pre-enablement, no GitHub `digest`, no `.blockmap`, only `path+sha512`, no `files[].size`, or no `latest.yml`): **manual recovery** → reconcile exact tag; verify what's authoritative; **if `latest.yml`, version, size, or sha512 can't be verified → `verification_state='failed'`, NOT eligible**; recovery = attach/correct `latest.yml` + assets on the existing tag OR **republish a new version** per policy; **never inherit prior approval**; older metadata can't prove authenticity beyond manifest sha512 + recomputed sha512 + GitHub size/id; re-poll avoids re-downloading large installers when authoritative metadata unchanged. **Changed artifact → revoke approval.**

### Per-check meaning

`repository_fixed`, `release_published`, `not_prerelease`, `manifest_present`, `manifest_bounded`, `manifest_schema`, `manifest_version_match`, `no_manifest_staging`, `artifact_urls_canonical`, `installer_present`, `blockmap_present`, `size_match`, `downloaded_size_match`, `sha512_match`, `github_digest_match`, `checksum_reused`, `artifact_download`, `publisher_signature_check_preserved`. Results + failure reasons stored in `app_releases.verification` + shown in Command Central. 

## Approval & rollout (Command Central)

`renderer → preload → main IPC → src/main/domains/taskcenter.js → Supabase`. App Versions shows **selected product, GitHub publication status, verification results, last successful check, Command Central rollout status separately** + **Needs artifact approval** (verified + artifact + `approved_artifact_fingerprint != artifact_fingerprint`) separate from rollout. **Check for releases** + review + clear retry/reauth. **Exact version + artifacts + intended percentage before approval.** **Explicit staged or full approval** (`approve_staged` pct / `approve_full`). **Recovery: `approve_artifact`** on a verified `full`/`rolling_out`/`paused` record missing current artifact approval (e.g. pre-enablement legacy release discovered as verified, `approved_artifact_fingerprint` unset) — preserves status + percentage + paused + paused_from; `approval bound` shown when `approved_artifact_fingerprint=artifact_fingerprint`. Legacy `full` + `approve_artifact`. Legacy staged `approve_artifact` keeps 25% (NOT upgrade-to-full). Legacy paused `approve_artifact` keeps paused (then explicit `resume`). `approve_full` on rolling_out **widens distribution** and routes through explicit confirmation. **Pause** for rolling_out + full. Paused `resume` returns prior `paused_from`; a paused FULL resumes full. **Resume** returns actionable `APPROVAL_MISSING`. **Pause / resume / percentage adjust / retire.** Valid transitions. **Master admin** (`requireMasterAdmin`) + **`command_central.releases.manage`** + **fresh reauth** (`requireFreshCommandCentralReauth`) (+ `command_central.view` reads). **Actor from authenticated main process**; renderer actor fields stripped. **Structured `{ok:false,error,code,reauthRequired}`** propagated; **inputs retained on failure**; **duplicate submissions disabled**; **out-of-order responses guarded on product switch**; **success after authoritative result + list refresh**. **Discovery never sets force_update or starts a rollout; discovery can verify an older release but can never bind approval; only `app_release_apply_action` (`approve_*`) can.** 

## Desktop updater binding

`src/main/releases/gatedUpdater.js`, wired in `src/main/index.js`. Installed **electron-updater 6.8.9**. **Replace boolean gate.** Authorization = specific product + version + artifact identity. **No unrestricted-GitHub fallback.** 

- **setFeedURL `{provider:'generic', url: <canonical approved tag base>}`** → checks **approved tag directly**, not GitHub-latest; PLUS **reject any result not exactly matching** version/tag/artifact/sha512/size/safe-name/no-external/no-staging. 
- **`isUserWithinRollout → true`** (Command Central sole authority; manifest `stagingPercentage` rejected); `allowPrerelease=false`, `allowDowngrade=false`, `channel=latest`, `autoDownload=false`, electron-updater signature verification intact. 
- **Same policy** for startup, periodic (4h), manual `update:check`, `update:download`, `update:install`, **automatic install-on-quit** (own `will-quit` guard; electron-updater un-gated `autoInstallOnAppQuit=false`). 
- **Revalidate before download AND install, incl. cached downloads.** Re-pin + re-verify provider; `getAuthorization` again; artifact identity compare; **recompute sha512/sha256 + size of the downloaded file on disk**; re-authorize before `quitAndInstall`. **Races:** pause/retire/artifact-change/new-release-in-flight between check↔download↔install → defer. 
- **Gate outage:** `GATE_UNAVAILABLE`, **"update eligibility could not be checked"**, defer; **running app unaffected**; no fallback. Raw `update-available`/`update-downloaded` not forwarded ungated. 
- **Not shown/downloaded/installed under A's approval if it's B.** 

### Exact installer URL binding (fix 2)

- **Derive** expected `latest.yml` + installer locations from the allowlisted per-product repository + **exact approved tag** + **approved asset name**; `setFeedURL` base == server `canonical_base`, independently re-derived + compared. **Authorization `product_id` == current product**; valid evidence required: approved **name + size + sha512 checksum + artifact fingerprint**; `verification_state='verified'`; `approved_artifact_fingerprint=artifact_fingerprint`. 
- **Validate ORIGINAL manifest asset value before reducing/normalizing.** `match.url` original == approved name. **Permitted canonical asset name:** `^[A-Za-z0-9._-]+$`, no `.`/`..`, no nested `/`, no `\`, no absolute (`/`,`//`), no scheme (`http:`,`file:`,`a:b`), no protocol-relative, no `..` traversal, no **encoded separators/traversal** (`%2F`,`%5C`,`%2e`,`%25`,`%00`, `%3F`, `%23`, bad percent-encoding), no query `?` / fragment `#`, no whitespace/control, no cross-product. Same rules at discovery (`releaseManifest.safeAssetName` + `resolveArtifactUrl`, reject external + canonical escape) + updater. 
- **Compare installer ACTUALLY SELECTED by installed provider + NSIS** (`electron-updater` `GenericProvider.resolveFiles` + `findFile(...,'exe')`, built with `newBaseUrl`, real 6.8.9) to **exact expected canonical URL** `canonical_base + '/' + approvedName`; original `info.url` == approvedName; `sha512` + `size` == approved; **every consumed artifact URL** under canonical tag root; **exactly one `.exe`**; no `packages`; no `stagingPercentage`. 
- **Distinguish GitHub asset delivery redirect vs manifest selecting another artifact location.** We bind the **manifest-selected location** to the canonical URL; a GitHub `302`/`objects.githubusercontent.com` **download delivery redirect at fetch time is fine**; we do NOT allow a **manifest entry** pointing at a nested/archive/external/wrong-tag/wrong-repo location, even with matching hash+size. 
- Checks applied **before offering + before downloading.** Re-check + re-pin + re-verify before `download`. **Serialize** (`serialize(...)`) `checkForUpdates`, `downloadUpdate`, `gatedLaunch` on shared `autoUpdater` + `lastAuthorization` + installer cache; **overlapping startup/periodic/manual/download cannot repin between verification and use.** 
- **At installation** verify `autoUpdater.installerPath` (file Electron `doInstall` opens) == file the wrapper hashed; recompute sha512+sha256+size; if Electron selected a different cached file, re-hash + require identical bytes. Revalidate authorization + fingerprint + version + artifact + cached file. **Windows publisher/signature verification intact; gate unavailable → fail closed.** 
- **Cases covered:** original `archive/fixture.exe`; wrong tag/repo; missing size; different checksum; two executables; canonical valid; `isUpdateAvailable:false`; rejected → no offer + no download; overlapping request. 

### Install launch, failure, quit (fix 3) — installed electron-updater 6.8.9

Verified `node_modules/electron-updater` **BaseUpdater.js + NsisUpdater.js** + `electron-updater@6.8.9`. 

- `BaseUpdater.quitAndInstall(isSilent,isForceRunAfter)` returns **void**; on sync `install()==true` it `setImmediate(app.quit)` + emits `electron.autoUpdater.emit('before-quit-for-update')`; on `false` resets `quitAndInstallCalled` + does **nothing**; it does NOT throw; absence of exception ≠ installed; void return ≠ success. 
- `BaseUpdater.install(isSilent,isForceRunAfter)` returns **boolean**: false if `quitAndInstallCalled`, no `installerPath`/`downloadedFileInfo`, or `doInstall` returns false; **sync `doInstall` throws → `dispatchError` + return false**; `quitAndInstallCalled` set before attempt; **`before-quit-for-update` = scheduled handoff, NOT installer success**; no async success callback. 
- `NsisUpdater.doInstall` returns **true synchronously** after calling `spawnLog(installer,args).catch(... elevate/openPath/dispatchError)` (NOT awaited); inside `spawnLog`, async spawn rejection can occur after `resolve(true)`, so **async spawn failure cannot reliably be observed by `install()`; `spawnLog` resolves on `pid`, not process start confirmed.** `verifyUpdateCodeSignature` happens at **download** time (`NsisUpdater` `verifySignature`, `dispatchError` on invalid signature → `ERR_UPDATER_INVALID_SIGNATURE`, removes temp; **not disabled**). 
- `src/main/releases/safeInstall.js` `launchGatedInstall`: does NOT blindly call `quitAndInstall`. Calls `install`. Checks sync boolean; observes `error` + `before-quit-for-update`; **bounded `settleMs` + `timeoutMs`.** On launch `false`/sync throw → `success=false`, `appRemainsUsable`, `retryable`, **reset `quitAndInstallCalled`**; app NOT quit; **not** report `installed`, only `launched/handoff`, not completion; retry requires **re-run authorization + re-verify cached file**. On async `error` observed → `async_error`, `success=false`. 
- **Explicit `installUpdate`:** revalidate + verify + `launchGatedInstall`. **Launch failure → app remains usable + `success=false` + safe retry; `app.quit()` NOT called.** Success → `app.quit()` to let installer run; **returns `launched`, not `installed`.** 
- **`installOnQuit` + `will-quit`.** `event.preventDefault`. **Attempt gated install at most once** (`launching`, `installAttempted`, `quitGuardActive`, `quitInstallHandled`, `isInstallAttempted`, electron `quitAndInstallCalled`). Gate unavailable / approval revoked / invalid verification / cached-file invalid / installer handoff failed → **finish original exit WITHOUT installing** (`app.quit()`); never leave app waiting; **bounded fallback `QUIT_FALLBACK_MS`.** No recursive `app.quit()` loops; no duplicate installer. Since `will-quit` + explicit install can't both run, explicit install short-circuits `will-quit`. 
- **Limit:** because installed NsisUpdater doesn't propagate all async spawn failures, `launchGatedInstall` can confirm *handoff attempted* + `error` events it can observe + sync result; **actual NSIS installation success/failure can only be confirmed on installed Windows** + NSIS logs. We don't claim `installed`. 
- **Cases covered:** real `BaseUpdater`, `launch_false`, sync throw→installed `dispatchError`+`launch_false`, async `error`, successful handoff, at-most-once, no download retry without revalidation, failed launch during normal quit, `isUpdateAvailable:false`. 

## Stable cohort

Persisted **`release-installation-id`** in existing userData (`loadOrCreateInstallationId`). Created once, **preserved across restarts**, not a secret, not re-keyed. **Back-compat seeding:** seeded with **exact previous value `sha256(userDataPath).slice(0,24)`** then persisted → **device keeps its current cohort across migration**; only residual effect = if userData later moves it no longer re-derives (persisted wins); PostgreSQL `abs(hashtext)`→`abs(hashtext::bigint)` changes assignment only for `hashtext=INT_MIN` (previously errored → no offer; now deterministic). Server-deterministic `(bucket < rollout_pct)`. **Local-Bar-only mode / non-cloud workspace: no cloud check.** 

## Compatibility boundary + safe bridge + enablement order

**Already-installed binaries with legacy fail-open / latest-feed behavior cannot gain protections from a database migration alone.** Such clients would still read GitHub latest + previously fail-open; they remain exposed until upgraded to a client shipping `gatedUpdater`. 

**Safe bridge (CORRECTED — a GitHub-only release is NOT enough).** A legacy `C-1` client calls `app_check_product_update_availability`. Currently that RPC returns `update_available=false` when there is **no eligible active `app_releases` row**, and `C-1` then returns no-update **without checking GitHub** (and on RPC error legacy `C-1` fails open to its feed). So publishing `latest.yml`+installer on GitHub alone can strand `C-1`. 

Per product (`lodge-camp`, `hotel`, `hospitality-pos`), tested order:
1. Apply migration. 
2. **Publish signed client `C`** (contains `gatedUpdater`) on the canonical tag with `latest.yml`. 
3. **Create + approve `C`** so `app_check_product_update_availability` returns `update_available=true` for `C` (legacy gate: product-scoped `app_releases`, `channel='stable'`, `status in (rolling_out,full)`, version `C` > `C-1`, cohort) **AND** `app_check_product_release_authorization` authorizes `C`. **Do not approve before `latest.yml` + signed installer are on the canonical tag.** 
4. **Verify per product incl. installations already on the latest legacy version `C-1`** on a disposable copy: `C-1` → `update_available=true` → reaches `C`; once on `C`, `app_check_product_release_authorization` then governs. **No GitHub-only bridge claim.** 
5. `app_check_product_update_availability` (legacy) signature/semantics **kept** for already-installed `C-1`; **new `C` uses `app_check_product_release_authorization`.** Server migration does NOT retroactively protect legacy binaries; **already-installed `C-1` keeps running and needs to actually install `C`.** 
6. New gate requires **explicit approval bound to verified artifact** (`approved_artifact_fingerprint=artifact_fingerprint`); discovery never activates; **pause stops new offers**; no fallback. 
7. **Scope:** Legacy POS is NOT part of this bridge (own app/feed/gate, `app_check_product_update_availability('hospitality-pos',...)`). 
**Server change does not expose a newer release.** 

**Effect of pause on downloaded + already-installed:** pause stops new offers + blocks install of a downloaded cached artifact (revalidated); already-installed versions keep running; no rollback; no forced downgrade. 

## Operational recovery

- **Silent failure / stuck Start (original):** backend rejection returns `{ok:false,error}` (`reauthRequired`/`code`); form retained; explicit confirmation; authoritative reload. Re-authenticate Command Central (fresh reauth, 10 min) + master admin + `command_central.releases.manage`, retry. 
- **No discovery:** `app_release_discovery_state.last_error` + `consecutive_failures`; retry; rate-limit backoff (`retry-after`); scheduler independent per product; manual **Reconcile existing release** exact tag. 
- **Artifact verification failed:** `app_releases.verification.reasons`; fix `latest.yml`/assets on tag OR republish new version; re-run Check; **not eligible until `verification_state='verified'`.** 
- **Changed artifact:** approval revoked; `previous_artifact_fingerprint` + `artifact_changed_at`; re-review + re-approve new version OR restore exact original artifact on tag. 
- **Stale revision:** `STALE_REVISION`; reload + retry; `operation_id` retry safe. 
- **Gate outage / updater:** `GATE_UNAVAILABLE` "update eligibility could not be checked", defer; retry later; **no fallback**; clear cached `release-installation-id` only with care (changes cohort once); cached downloaded artifact revalidated before install (tampered cached file rejected). 
- **Paused/retired unexpectedly:** `app_release_events` history; resume requires verified; retired terminal. 
- **Linked release schema (2026-12-04):** applied only `20261204100000`. Verified the migration record, all three product seeds, draft default, approval fingerprint column, grants/RLS, and unchanged legacy gate. All three product gates returned `no_authorized_release`. Broader migration parity, linked lint, scheduler activation, and signed Windows acceptance are separate checks.

## Migration order

1. All existing migrations through current tip. 
2. `20260721153000` (product scope + unique + legacy RPCs) — already in chain. 
3. **`20261204100000_command_central_release_automation.sql`.** 
4. Verify `app_releases` default `draft`, `app_release_products`, `app_release_events`, `app_release_discovery_state`, grants, `notify pgrst`. 
5. **Enable scheduler** only after step 3 + secrets. 
6. Ship signed client with `gatedUpdater`; then approve in Command Central. (See bridge.) 

## Verification performed (local; not live)

- `npm run test:release-architecture` **pass**. 
- New `tests/release-automation.test.mjs` (version normalization, real `latest.yml`, external/cross-product rejection, fingerprint, discovery fixtures incl. timeout/rate-limit/malformed/independent, older release, trusted sha512/digest, wrong-product, prerelease, missing assets), `tests/release-gated-updater.test.mjs` (**A approved + B GitHub-latest rejected**, gate outage, pause after check, cached revalidation, install-on-quit, **real electron-updater GenericProvider + parseUpdateInfo + resolveFiles**, persisted cohort), `tests/release-discovery-service.test.mjs`, `tests/release-automation-ipc.test.mjs`. 
- Existing `tests/typecheck/renderer-desktop-api/releases-raw-boundary-behavior.test.mjs` (silent-failure + retained form) **pass**; `tests/command-central-regression.test.mjs` **pass**; `npm run build` **pass**. 
- **Disposable PostgreSQL 17**: `tests/release-automation-disposable-postgres.ps1` applies `20260721153000` + `20261204100000`, runs `tests/release-automation/*.sql` **pass**, incl. transitions, verification gate, optimistic concurrency, retry replay, audit atomicity, paused/retired multi-version, cohort, legacy cutover, service-role, **concurrent reconciliation → exactly one draft**. 
- **Pre-existing reproducing failure (separate, unchanged):** `npm run test:release-behavior` fails on `assert.match(... /state\.supabase\.rpc\('create_pos_order_v3'/)` in `tests/release-behavior.test.mjs` because `pos.js` uses `(state.supabase).rpc('create_pos_order_v3',...)`. POS untouched; assertion not loosened. Also `npm test` (production-guardrails) pre-existing `supabase.rpc('get_pos_sales_summary'`, and `tests/preload-api-equivalence` pre-existing `refreshSettingsFromServer` snapshot mismatch. 

## Bar manual impact

See `docs/bar-manual/remediation-impact-2026-12-04-release-automation.md`. Command Central changes are internal admin, no Bar customer manual update. Customer-visible `hospitality-pos` cloud-update safe-deferral is documented here; local Bar unchanged + not in distribution; no PDF/screenshot change; reassess before shipping `hospitality-pos`.
