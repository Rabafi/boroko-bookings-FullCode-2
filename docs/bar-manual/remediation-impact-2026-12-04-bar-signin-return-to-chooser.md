# Bar manual impact - return to business chooser from Bar sign-in (2026-12-04)

```text
Bar manual impact:
- Required
- Affected tasks or sections: Bar sign-in when no Bar profile is selected on the computer ("No Bar is selected..."); returning to the business chooser / Welcome options.
- Screenshots affected: Bar sign-in no-profile notice; business chooser.
- Quick-start affected: Yes, first-run guidance can reference how to reach Connect, Restore and Open Restaurant before staff sign-in.
- Verification performed: source review of Login.jsx and the main-owned `barLocal:showWorkspaceChooser` transition; confirmed the chooser offers Open Restaurant, Open saved local Bar, Set up a new Bar, Connect this till to an existing Bar server, and Restore an existing Bar; confirmed the switch response is `{ workspace: 'chooser', switched: true }` and the renderer re-enters the window; `npm.cmd run build:hospitality-pos` passed and the compiled Login chunk contains the new action.
- Reason if no update is required: n/a
```

## What changed for the customer

- The Bar sign-in screen that reports "No Bar is selected on this computer yet" now has a **Back to Welcome or choose a business** button.
- The button uses the existing main-process workspace transition rather than only changing the page address. Saved Bar profiles, the cloud session/cache/queue and pending operations are preserved.
- The same working transition replaces the previous bottom "Back to choose, connect or restore a Bar" link handler, which produced "The business chooser did not confirm the change" even after a successful switch.
- If the workspace response cannot be confirmed directly, the action rechecks `barLocal.getStatus` for the committed chooser state before reporting a failure. Raw Electron IPC text is not shown to the customer.

## Destinations reachable from the Bar sign-in action

- Open Restaurant
- Open saved local Bar (when a saved local Bar is available)
- Set up a new Bar on this computer
- Connect this till to an existing Bar server (when no saved local Bar is present)
- Restore an existing Bar

## Deferred before release

- Approved manual and quick-start text for the new return action.
- Updated screenshots of the sign-in notice and chooser.
- Packaged offline-guide verification for `hospitality-pos`.
