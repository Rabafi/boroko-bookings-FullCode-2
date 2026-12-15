# Independent saved Bar chooser-loop finding — 14 November 2026

Status: FAIL / open. Priority P1, saved Bar entry blocked. Luna owns implementation; this review changes no product code.

The user reports that Open Bar stays in the same window but returns/stays on the original chooser. The displayed Restaurant metadata warning is not evidence the Bar database is damaged.

Executed the reviewer-owned `review-chooser-loop-2026-11-14.mjs` against the current real runtime, WorkspaceHost and registered IPC. Synthetic storage reproduces a parent unable to decrypt a child profile with a completed public summary. No customer files, database, live service or Electron process were used. Exit 0 confirms the defect assertions:

- selectLocalBarWorkspace reports switched=true/local_bar/generation=2.
- getStatus reports active_workspace=local_bar, configured=false, authority_mode=cloud, workspace_choice_required=true.
- getChooserEntry no longer contains saved_profiles outside host chooser state.
- Second selection reports success but callback has no generation, so main's generation-gated renderer reload is not scheduled.

Source chain: src/main/bar-local/electronRuntime.js selectLocalBarWorkspace chooses recovery from parent entry; enterLocalBarWorkspace recovery skips loading protected authority; getStatus treats local_bar/unconfigured as workspace choice required. App.jsx returns the neutral original chooser and interprets missing saved_profiles as unavailable Restaurant metadata. This reproduces the observed routing loop at the runtime/IPC boundary; actual Windows key context and the running user's binary are not independently verified.

Existing neutral-original-chooser-rendered.test.mjs checks Open Bar dispatch only, not arrival at local login. It cannot establish transition completion.

Remediation sent to Luna: distinguish pending verification/recovery from neutral choice; validate a completed Bar in the correct protected context, preserve identities and journals, reach original local email login for valid setup, and show explicit safe recovery for unreadable setup without looping, cloud fallback, PIN reset or setup recreation. Verify actual same window plus renderer reload, valid child context and genuine invalid profile. Keep six-area completion open.

Manual impact: review only. The eventual original-screen/recovery behavior needs an internal manual-impact entry; customer PDFs remain deferred by user instruction.
