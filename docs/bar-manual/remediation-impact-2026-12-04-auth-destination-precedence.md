# Bar manual impact - explicit business destination precedence at sign-in (2026-12-04)

```text
Bar manual impact:
- No manual update required
- Affected tasks or sections: Internal desktop sign-in routing for an account that is both a Tsa Bonno administrator and a member of one or more cloud businesses. Ordinary Bar owner/staff sign-in and the local Bar sign-in route are unchanged.
- Screenshots affected: None required. The destination chooser and its business labels already exist and are not described in the approved Bar customer guide.
- Quick-start affected: No. This change does not add or remove a customer action, screen or control.
- Verification performed: source review of `auth:login`, `Login.jsx`, `LodgeChooser.jsx`, `preload/index.js`, `authLogin.js` and the membership RPC contract; confirmed the pre-sign-in chooser marks its picked business as explicit while a saved/default profile is not a selection; `npm.cmd run build:hospitality-pos` passed and the compiled main bundle contains the destination validation and admin/business selection codes, with the explicit-sign-in business marker present in the compiled Login and LodgeChooser chunks.
- Reason if no update is required: The change fixes which existing authority is used after an operator explicitly chooses a business. It adds no customer-visible workflow, permission, recovery step, stock or financial behavior, and the Bar manual does not document Command Central or dual-role destination selection.
```

## What changed

- An explicit business selection (`selectedLodgeId`) now goes directly to the existing business sign-in path. The master-admin credential check is skipped for that request, so a successful admin password check cannot replace the chosen Restaurant/Bar with a Command Central session.
- The pre-sign-in business chooser passes the picked business as an explicit sign-in destination. A saved/default profile alone does not count as an explicit choice, so the existing verified Command Central behaviour is preserved when no business is picked.
- The chosen business is still rechecked server-side against the authenticated account's active memberships for the current product, and the exact business is authenticated through `authenticate_user_from_supabase`.
- A failed explicit selection returns a clear sign-in error and keeps the operator on the business sign-in path. It does not fall back to Command Central.
- A sign-in with no explicit business selection keeps the existing master-admin behaviour and, where applicable, the existing verified destination chooser. Command Central remains an explicit destination action.
- Local Bar sign-in, credentials, routes and the shared customer sign-in form are unchanged.

## Deferred before release

- Live acceptance with a real dual-role account against the linked Supabase project.
- Installed-app verification and any approved-guide reassessment if the dual-role destination chooser becomes customer-documented.
