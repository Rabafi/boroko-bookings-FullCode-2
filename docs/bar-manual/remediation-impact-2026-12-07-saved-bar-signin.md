# Bar manual impact - saved Bar sign-in routing (2026-12-07)

```text
Bar manual impact:
- No customer manual update required
- Affected tasks or sections: opening an already-commissioned saved Bar on this computer. The plain local Bar sign-in form now appears instead of the "set up this computer as your Bar server" screen.
- Screenshots affected: none. This restores the existing sign-in screen; no standard workflow control, label or layout changed.
- Quick-start affected: No. The existing "open your saved Bar and sign in" guidance is unchanged. If a saved Bar profile cannot be opened, the app shows a fail-closed message and a "Back to Bar setup choices" route to the existing recovery options.
- Verification performed: source trace of the pre-login authority decision (protected adapter scope only), focused source tests in `tests/bar-local/local-bar-saved-signin.test.mjs`, and `npm.cmd run build:hospitality-pos`.
- Reason if no update is required: the change repairs routing for an already-commissioned Bar back to its original sign-in form and adds a fail-closed error/recovery state. It adds no new operator workflow, permission, financial action, stock behaviour or daily task the manual needs to teach.
```

## What changed for the operator

- An already-commissioned saved Bar (for example, a Windows computer that is already this Bar's server) opens the single plain **Sign in** form. It no longer shows "Set up this computer as your Bar server".
- Only the saved Bar's own protected authority profile and local service can open that Bar. A business label, a leftover new-setup hint, or a saved setup summary cannot.
- A genuine new Bar, a resumable draft, an explicit **Connect a till**, an explicit **Restore an existing Bar**, and an explicit **Restaurant** choice keep their existing routes.
- If a completed Bar's protected profile cannot be loaded, the app does not start commissioning and does not fall back to cloud sign-in. It shows a clear local message that the saved setup, records and operating data are preserved, with **Back to Bar setup choices** and **Check again**.

## Not changed

- Local Bar sign-in still submits only through the local Bar service. No cloud credential is used for local sign-in.
- No entitlement, role or outlet check was relaxed. Entitlement stays fail-closed.

## Deferred before release

- Installed acceptance of the saved Bar sign-in flow on the Rabafi Pub computer.
- Approved screenshot of the fail-closed saved-profile message, if the manual later documents recovery states.
- Packaged offline-guide verification for `hospitality-pos` (unchanged; no guide content changed).
