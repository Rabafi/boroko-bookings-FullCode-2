# NEXT-36 phone snapshot dependency

The Manager PWA owner view currently consumes Cloud Sync owner-receiver sales
and operations projections and seals received data in its device-local vault.
Those projections do not include the desktop daily briefing. Its offline vault
can show previously received owner projections, but cannot obtain a new local
briefing while disconnected from the receiver.

The local Bar service supports explicitly configured LAN TLS and CORS.
Its existing query endpoint requires a registered device and an authenticated
staff session and returns source-specific data. The PWA owner view has no local
Bar enrollment or session transport. The desktop briefing is assembled from
scoped report and expense reads, with its own calculation and cache version.

Identical desktop and phone snapshots therefore need a shared versioned,
approved summary producer and contract with source watermark, date, scope,
currency, timezone and coverage. A local phone path also needs deliberate
device enrollment, revocation, role authorization, authenticated LAN TLS delivery
and a scoped encrypted vault consumer that shows the last received version and
date. The hosted owner receiver cannot supply an offline LAN read. No new public
path or unauthenticated local endpoint was added.
