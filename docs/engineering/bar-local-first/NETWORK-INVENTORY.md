# Bar network inventory (v2 batch 00)

Date: 2026-12-13. Contract: **only Cloud Sync may use the internet.** With
Cloud Sync unconfigured/disabled, a local Bar install must initiate zero
external requests — including on a connected network, at first install,
setup, cold restart, idle, licence checks, updates, printing, reports,
backups, restore and upgrades. Loopback and the authenticated LAN to the
Main Server are local traffic, not internet egress.

## Inventory by surface

| Surface | Call site | Class | Local-mode behaviour |
|---|---|---|---|
| Bar service HTTP client (Modern/Legacy tills) | `src/main/bar-local/client.js`, `legacy-pos/src/main/bar-local/client.js` | Loopback/LAN to Main Server | Allowed local traffic; pinned authority scope |
| Bar service (`services/bar-local/src`) | `operations/cloudSync.ts` receiver dispatch + link | Designated Cloud Sync | Runs only when configured+enabled; approved transport currently refuses (no live egress); disabled transport never schedules |
| Bar service | `operations/cloudRecovery*.ts`, admin cloud-recovery routes | Encrypted-recovery Cloud Sync purpose | Scheduler gated on `BAR_LOCAL_NETWORK_POLICY=full` (`server.ts`); manual routes (`status`, `restore-points`, `download`, `link`, `escrowed-key`, `upload`) now pass the RS12 `assertNetworkPurpose('encrypted_recovery')` guard BEFORE any `getVerifiedOwnerSession`/network call — refused unless policy `full`, with the local-recovery alternative named. Local-only routes (`session/enroll`, `session/revoke`, checkpoint-session, cutoff) make no external call and stay available so a paused purpose can still be disarmed locally |
| Bar service | Licence refresh (`admin.ts` sync_entitlement_grant) | Licence-delivery Cloud Sync purpose | RS12 ordering fixed 2026-12-14: the `assertNetworkPurpose('licence')` guard now runs BEFORE `getVerifiedOwnerSession` (which POSTs a token refresh to `/auth/v1/token`) — previously the guard ran after the refresh could already have egressed. Refused unless policy `full`; signed file import stays offline-available. §5: purpose carries a closed action allowlist (`sync_entitlement_grant` only); hosted publication resolves terms in one locked SQL reservation (migration `20261214120000`, undeployed) and invalid effective features / unsupported purchased bundles refuse instead of publishing a subset. **No licence-delivery ack exists in the current CC/receiver contract** — adding one is gated on a new contract, not invented here |
| Main process | Licence delivery coordinator (`src/main/bar-local/entitlementDelivery.js`) | Licence-delivery schedule | **§5 item 2 (2026-12-14):** daily delivery is scheduled in Main on owner sign-in (stable scoped delivery ID, single-flight, owner-eligible + full-policy checked in Main, nonsecret persisted outcome). The renderer daily timer (staff-ID/localStorage) is removed; operator buttons still call the same IPC, now coordinator-backed. No other renderer timer calls licence refresh (grep-verified) |
| Bar service | Cloud reporting run (`admin.ts` cloud-sync/run) | Reporting Cloud Sync purpose | RS12 purpose gate: denied under `offline`, allowed under `reporting_only`/`full`; worker transport additionally refuses live egress until separately authorised. §5: the worker itself re-gates (`run()` F42 gate, send-time check in `uploadBatch`, scheduler `start()` and final-sync refuse under `offline`), and `server.ts` does not arm `cloudSync.start()` under `offline` — licence-only Bars schedule zero reporting work (regression: `services/bar-local/tests/cloud-sync-policy.test.mjs`) |
| Bar service | Owner receiver link (`admin.ts` cloud-sync/link, `boundedFetchJson`) | Loopback-only test receiver | Remote receivers refused (`503`); loopback disposable receiver only — local traffic, not internet egress |
| Bar service | Owner receiver connection test (`admin.ts` boundedFetchJson) | Owner-initiated Cloud Sync setup probe | Manual only; no passive traffic |
| Bar service | Witness client / replication | LAN to standby/witness hosts by config | Local network only; enroll refuses public primaries |
| Modern desktop updater | `src/main/releases/gatedUpdater.js`, `src/main/index.js` startup/4h checks | Hosted Command Central updates | Early-return unless cloud workspace active; local mode uses staged local updates only |
| Modern auth | `src/main/domains/authClients.js` | Hosted Supabase auth | `autoRefreshToken:false`; clients are built only in hosted flows |
| Legacy POS updater + health | `legacy-pos/src/main/index.js` `setupAutoUpdater`, `publishLegacyPosDeviceHealth`, `initSupabase` | **Was passive internet egress in local Bar mode** (embedded Supabase config set `isOnline=true`; 8s + 4h GitHub checks, 15-min health publishes) | **Fixed 2026-12-13:** `hasLegacyLocalBarProfile()` gates Supabase init (no auto-refresh client), update check/download/install and both timers when a bar-local authority profile exists under userData |
| Legacy mesh | `legacy-pos/src/main/mesh/legacyMesh.js` | Signed LAN mesh | Local network only |
| Renderer | Supabase recovery panel (`BarRecoveryPanel.tsx`) | Owner-initiated optional recovery | **No renderer Supabase client (§5 follow-up 1, 2026-12-14):** sign-up/sign-in/verify-OTP/resend run in Main (`createPublicBarRecoveryClient` + IPC `cloudRecoverySignUp/SignIn/VerifyOtp/ResendVerification`), gated on the encrypted-recovery purpose (full policy) and the configured project origin; JWTs never leave Main. Saved-session refresh in Main is likewise full-policy gated |
| Manager PWA | `manager-pwa/src` direct Supabase queries | Owner reporting (sync client boundary) | Batch 11/W14: route reads through verified sync snapshots; today it queries on view — recorded gap |
| Renderer CSP | `src/renderer/index.html` `connect-src ... https:` | Shared hosted/local renderer | Not the egress boundary; service/main policy is. No remote fonts/scripts (self-hosted, `font-src 'self' data:`) |
| Main process updates | `src/main/releases/gatedUpdater.js` | Hosted Command Central updates | Early-return unless cloud workspace active (local Bar: deferred, no check/download); staged local service updates only |
| Main process push | `src/main/index.js` `notifyLodge` → Edge `send-push` | Hosted lodge path | No-ops without hosted `SUPABASE_URL`/push secret (absent in the local Bar build); never invoked by local Bar flows — inventoried, not gated, 2026-12-14 |
| Main process AI/mesh/hardware | `src/main/ai/aiOrchestrator.js`, `domains/mesh/meshClient.js`, `hardware/posHardwareAdapter.js` | Hosted AI / signed LAN mesh / local terminal bridge | Hosted-workspace surfaces or LAN/local device traffic; no passive local-Bar initiation found — inventoried 2026-12-14 |
| Main network-policy mirror | `src/main/barNetworkPolicy.js` | Mirror of service policy for SMTP/main egress gates | **Fail-closed (R17, corrected 2026-12-14): absent or unrecognised env mirrors as `offline`.** The installer always writes an explicit `BAR_LOCAL_NETWORK_POLICY` (preserved on upgrade; fresh install defaults `offline`), so absence in Main means a legacy/hand-run process where sending nothing is the safe side. The service keeps a `full` default ONLY for the absent-key dev context (installer-covered) but now refuses to load when the key is present-but-empty. The mirror never widens a purpose: service-side purpose gates in `admin.ts` remain authoritative |
| Legacy POS mirror | `legacy-pos` local-Bar mode | Legacy tills | Passive egress already gated (row above); a legacy `full` policy value grants no blanket egress to new purposes — manual recovery/licence routes enforce purpose gates in the service, legacy clients only mirror |

## Fixed in this batch

- Legacy POS local-Bar egress gate (above). Regression:
  `legacy-pos/tests/legacy-pos-regression.test.mjs` →
  "Legacy local Bar mode initiates no passive internet traffic (offline contract)";
  suite 220/220, Legacy build green.

## Remaining gates (not claimed)

- Installed-build egress capture with internet available and Cloud Sync off
  (clean-VM / disposable install) — batch 11/20.
- Manual cloud-recovery routes under `offline`/`reporting_only` policy:
  **enforced 2026-12-14 (RS12-bounded)** — purpose gates in `admin.ts`
  run before any token-refreshing session call; RS12-A/B installed-build
  egress capture remains the external proof.
- Manager PWA snapshot-repository routing and local HTTPS shell (batch 11).
- 25-hour idle run and G1–G7 fault-matrix evidence (batch 20).

Manual impact: none customer-visible in this batch (Legacy update checks now
answer "staged locally" instead of attempting a network check on Bar tills;
no guide workflow change).
