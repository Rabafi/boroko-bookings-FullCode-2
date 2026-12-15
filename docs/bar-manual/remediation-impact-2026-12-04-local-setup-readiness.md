# Bar manual impact - local Bar setup readiness repair (2026-12-04)

```text
Bar manual impact:
- Required
- Affected tasks or sections: Bar setup readiness / first-run setup; optional cloud recovery status.
- Screenshots affected: Setup Readiness page (connected, empty catalogue, and unverified states).
- Quick-start affected: Yes, first-run setup guidance references this page.
- Verification performed: source review of the local Bar readiness route; confirmed the page uses authenticated `barLocal.refreshReadiness`; confirmed empty-catalogue guidance links to Products; confirmed no Restaurant POS IPC call in local mode; `npm.cmd run build:hospitality-pos` passed.
- Reason if no update is required: n/a
```

## What changed for the customer

- In local Bar mode the setup page reads core readiness from the authenticated local Bar service. It no longer calls the Restaurant POS setup handler, which is not registered on a local Bar install.
- A confirmed empty catalogue now shows **Add your first product**, which opens the existing Products screen.
- If the local readiness read fails, the page shows one clear message with a **Refresh** action. No stage is treated as complete and raw IPC/technical errors are not shown.
- Core service readiness is explicitly described as not confirming device tests, cash-up, or full venue commissioning. Unknown setup stages remain **Not verified**.
- If the optional cloud recovery status route is unavailable, the page shows **Cloud recovery status unavailable** and keeps local setup and trading usable.

## Documentation follow-up

The setup-readiness screenshot and first-run text are now out of date. Before releasing `hospitality-pos`, update the approved customer manual and quick-start, recapture the Setup Readiness screens (connected, empty catalogue, unverified), record the evidence, and verify the packaged offline guides and manifest checksums per `docs/bar-manual/maintenance.md`.

This source change does not regenerate or approve PDFs, does not change the packaged guides, and is not installed acceptance.
