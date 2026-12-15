# Hillsview duplicate receipt correction — 13 November 2026

The user explicitly approved the one-RPC desktop transport grant and correction of the confirmed P500/P400 duplicate receipts. No other permissions or customer repairs were authorized by this approval.

## Verified production state

- Production project: `oicgpknsmtvcsjacymum`.
- Migration `20261113010000_event_duplicate_void_desktop_transport.sql` deployed at 2026-11-12 22:37 UTC (13 November 00:37 Botswana time). It grants only EXECUTE on `void_duplicate_event_payment(uuid,uuid,uuid,uuid,numeric,text,text)` to the desktop transport role `anon`. It preserves the existing actor, lodge role and PWA guards; no function business logic changed.
- The migration and deployment envelope both passed marker-guarded disposable rollback acceptance. A production request without an app session was independently denied with HTTP 401 / SQLSTATE 42501, `Access denied for this lodge`.
- Deployment evidence: `.tmp/approved-event-void-transport-deployment-20261113.json`. Migration SHA-256: `3e68e6390825ac42c715781fdcabd59c10397c94c53f16940419c7792edb5710`.
- The first production deployment attempt had a SQL quoting error and applied no change. The corrected envelope was tested with rollback on the disposable project before the successful deployment.

## Payment correction remains pending

Read-only preflight at 2026-11-12 22:28 UTC confirmed these three receipts remain active:

| Purpose | Receipt | Amount |
| --- | --- | --- |
| Original event deposit — preserve | `68c618b7-b53a-4cca-9457-2ef7d771b1dc` | P2,000 |
| Confirmed duplicate room receipt | `97853c6f-7f22-4a5b-a2c8-64e3254ce6ee` | P500 |
| Confirmed duplicate room receipt | `1b397a8f-573a-4de5-bfb3-9b5734124927` | P400 |

Lodge: `938f5dfc-0a15-4cda-b24b-3ae04c54d0f3`. Event: `3f591487-99d1-40f5-9e91-74886c68107d`.

Execute through the supported desktop bridge with its main-owned authenticated app session. Do not extract credentials or fabricate actor/session context. Preserve exact payloads and stable keys across uncertain retries. Verify both void links, unchanged original receipt, active recorded deposits P2,000, zero cash movement and audit records before claiming completion. Agreed final charges and balance remain unverified; no Room 12 or Mr Montsheng change is implied.

## App startup evidence

The latest pasted terminal log ends in `Cannot find module ...out/lodge-camp/main/index.js` after the reported main/preload build. The file subsequently existed with a later timestamp. Concurrent output cleaning is a hypothesis requiring verification. The earlier log includes successful server validations between 22:12 and 22:17 UTC but does not establish acceptance of the newly restarted runtime. Windows app inventory currently exposes no Lodge window. Luna is implementing the desktop correction bridge and investigating startup isolation; root owns production correction and readback.

No installer, release, payment correction, refund, deletion or cash transaction occurred in this checkpoint. No Bar customer workflow changed; no Bar manual update required for this scoped grant.
