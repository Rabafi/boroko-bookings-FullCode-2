# Bar manual impact - sign-in, business selection and first-run setup (2026-12-05)

```text
Bar manual impact:
- Required
- Affected tasks or sections: pre-login workspace chooser; Bar/dual-role sign-in form label; opening a saved offline session for the exact chosen business; first-run cloud owner setup when the owner email already has a Tsa Bonno sign-in; Main Server commissioning defaults.
- Screenshots affected: workspace chooser (four choices when no saved Bar), sign-in button label, owner setup error guidance for an existing email, Main Server setup time-zone default.
- Quick-start affected: Yes. First-run guidance should show the four pre-login choices and explain that an existing email uses its existing password.
- Verification performed: source review of App.jsx chooser, Login.jsx sign-in/saved-session handling, authSession/authLogin exact-business restore, authUsers existing-identity verification and settings.js resumable owner setup; `npm.cmd run build:hospitality-pos` result recorded in PROJECT_STATE.
- Reason if no update is required: n/a
```

## What changed for the customer

- **Pre-login chooser:** when no ready saved Bar exists, the chooser now always offers **Open Restaurant**, **Set up a new Bar on this computer**, **Connect this till to an existing Bar server** and **Restore an existing Bar**. Previously the new-Bar and connect actions only appeared for one specific empty status. A saved Bar still opens directly.
- **Sign-in label:** the primary form action is the plain **Sign in** wording on every desktop sign-in state. Opening a saved offline session remains available as its own action when the computer is offline.
- **Exact-business offline sign-in:** opening a saved session now requires a business (non-master-admin) session for the exact business chosen in the chooser. A session issued for another business is refused with a clear message instead of silently signing in elsewhere.
- **Existing-email cloud setup:** if the owner email already has a Tsa Bonno sign-in, setup asks for that existing password. It verifies the sign-in and links the new business to the same shared sign-in without changing the password or removing access to existing businesses. A wrong password stops setup with an actionable message; the draft profile stays open so the owner can retry safely.
- **Interrupted setup:** re-running an interrupted owner setup resumes the same owner profile instead of creating a duplicate or refusing with "email already exists".
- **Main Server setup:** the time zone now defaults to the computer's detected zone (still editable) instead of a fixed value. Preflight, server identity, pairing and data-changing confirmations are unchanged.

## Defects fixed in review follow-up (2026-12-05)

- **Exact draft-owner verification before cloud writes:** `initializeCompanySetup` now finds the owner only in the exact draft business, requires an `admin`/`super_admin` profile, refuses a non-owner email (`setup_owner_email_in_use`), and calls `ensureSupabaseAuthStaffUserReady(..., { lodgeId, requireOwnership: true })` *before* `saveSettings`. `ensureSupabaseAuthStaffUserReady` additionally verifies the existing owner's password through `signInWithPassword` when `requireOwnership` is set. A wrong password cannot overwrite cloud company settings or mark the profile READY. `remote_lodge_already_exists` still refuses an unrelated completed company. No cloud company-settings write or profile READY transition occurs until ownership and credentials are proven.
- **Explicit online selection vs saved offline profile:** `loginUser` now splits `explicitLodgeId` (only an explicit picker choice, `null` otherwise) from `effectiveLodgeId` (chosen business, else saved profile, for offline only). Online auth uses `explicitLodgeId`; both offline fallbacks use `effectiveLodgeId`. `authenticateOnline` no longer conflates the active profile with selection: the legacy `authenticate_user` RPC receives `p_lodge_id = explicit || saved`, and the returned `lodge_id` is checked against that same target. The chosen business survives a network drop into the trusted-session fallback.
- **Sign-in lock always released:** `Login.jsx attemptLogin` now wraps its body in `try/finally`; the offline saved-session early return can no longer strand `loginInFlightRef`. `setLoading` is released in a nested `finally`. Password reset (`sendPasswordReset`) is unchanged. **One plain sign-in form:** no visible admin wording or separate admin entry before authentication; the only `Open Command Central` destination appears *after* `auth:login` verifies the admin and returns `admin_business_selection_required`. 
- **Offline shortcut carries the current business + exact session:** `Login.jsx handleOpenSavedSession(selectedLodgeId)` receives the business selected for *this* attempt (from `attemptLogin`/`handleSelectCompany`, or `selectedBusinessId` on the standalone **Open Saved Session** action), requires a target business, and passes it to `auth:restoreSavedSession`. `restoreSavedTrustedSession` now **requires an exact matching saved session**: `targetLodgeId` is mandatory, candidates filter `session.lodge_id === target`, master-admin sessions are excluded, and the restored user's `lodge_id` must equal `target` (`business_scope_mismatch`/`business_session_required`). No unscoped fallback.
- **Cloud setup incomplete until owner verified:** `initializeCompanySetup` saves the company with `setup_complete:false`, creates/verifies the owner + membership (`createUser` `requireAuthIdentity`, or `ensureSupabaseAuthStaffUserReady` `requireOwnership`), runs `runAuthHealthCheck`, **then** saves `setup_complete:true` and marks the profile `READY`. Includes an **existing email that is new to this company**: ownership is verified via `signInWithPassword`, membership linked, while cloud setup stays incomplete until then. `saveSettings` gained `options.setupComplete`.

## Hosted change left unapplied

- `supabase/migrations/20261204103000_auth_identity_scoped_link_verification.sql` remains a source-only, unapplied hosted change. The desktop source verifies ownership before linking; the server-side migration is still recommended before relying on server-side scoped link verification.

## Deferred before release

- Approved manual and quick-start text for the four pre-login choices and existing-email setup guidance.
- Updated screenshots of the chooser, sign-in label and owner setup messages.
- Installed-app acceptance for dual-role sign-in, exact-business offline sign-in and existing-email setup.
- Packaged offline-guide verification for `hospitality-pos`.
