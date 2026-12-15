# Bar manual impact — shared desktop authentication recovery

Date: 11 November 2026  
Change: Main-owned desktop authentication status and visible recovery guidance.

```text
Bar manual impact:
- Required
- Affected tasks or sections: Sign-in/session recovery; network and sync status; preserve pending work while reauthenticating.
- Screenshots affected: The current guide does not show the new runtime auth notice or status labels. New safe fictional captures are needed for sign-in-required, access-denied, offline-unverified and temporary verification failure.
- Quick-start affected: Yes. Add the safe reconnect/sign-in path and state that pending operations remain saved; users must not clear queues or repeat uncertain payments.
- Verification performed: Source review, shared desktop build, auth recovery regressions, renderer typecheck. No authenticated Bar runtime or offline packaged guide session was available for visual evidence.
- Reason if no update is required: Not applicable.
```

The approved manual and quick-start have not been changed or promoted. This is a required release gate because the shared shell changes visible sign-in, access and sync recovery behavior. Before release, follow `maintenance.md`: verify each status on the Bar build, capture and annotate the real screens, update the manuscript, quick-start and evidence tables, rebuild and visually inspect both PDFs, then verify approved checksums and packaged offline open/save as an ordinary authenticated Bar user. No unsupported account or recovery instructions should be inferred from LodgingOS behavior.
