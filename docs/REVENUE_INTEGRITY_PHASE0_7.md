# Revenue integrity phases 0–7 — implementation and rollout status

**Not applied. No production or hosted-disposable mutation. No provider activation.**
This document is the phase-0 sign-off record for review, not release authorisation.

## Phase 0 — decisions and verification

- Role matrix: existing `src/shared/accessControl.js` capabilities are authoritative. `payments.record` is reservation-independent manual collection; `payments.refund` requires independent server-verified approval. `payments.refund` is not granted by the accounts-office `payments.record` default.
- Operating mode `accounts_office_manual`: reception handles reservations/guest operations; authorised accounts staff record payments; **no reception cash-up**, no provider, no automated bank/deposit reconciliation. Role changes are scoped to the configured lodge/mode. Other lodges retain their existing authorised collections. Capability overrides are per lodge.
- Cash policy for this mode: manual payment evidence + numbered receipts; reception cash disabled. C-09 is retained in schema/API shape but disabled. C-26 provider/bank settlement reconciliation is retained as `disabled`; other C-26 integrations are disabled. No SMS. WhatsApp is server-side with consent and durable status; provider, credentials, template approval and activation are deferred; no-configured returns `not_configured`.
- Offline policy: preserve existing eligibility and stable original keys. Unsupported or unverified financial intents are held, never rewritten to a new key, never silently dropped. Offline authority is not equivalent to server verification.
- Reconciliation rollout: `financial-reconciliation-v1` and historic receipts remain unchanged. `financial-reconciliation-v2` is additive; v1 readers/validators remain. Existing configured rate policies/tolerances are retained. All new thresholds are `pending_configuration`, including rate floor, random-check frequency, alert retry/cutoff grace, and C-09 thresholds. No production thresholds invented.
- Receipts: retain historic v1 receipts; retain existing numbered sequences; no renumbering. New C-25 references are unguessable and public output is minimal. C-11/C-26 claims require runtime source verification.
- **[VERIFY pending]** tenant runtime usage, actual role overrides, reception-cash use in other lodges (not in scope for this mode), existing receipt usage, offline queue production state, provider/template approval, independent-room-count staffing, emergency key handler, outage procedure, and C-09 staffing. No hosted acceptance was run.

## Phases and independent work

| Phase | Implementation in `20261203121000_ri_phases0_7.sql` | Remaining boundary |
|---|---|---|
| 0 | `ri_policy` + explicit policy records; role/capability checks; no new thresholds | product sign-off + runtime verification pending |
| 1 | role-scoped housekeeping retained; no reception narrowing introduced | reception report-only alternative + tenant notice pending; no PWA change in this migration |
| 2 | `ri_capture_occupancy_cutoff`, `ri_record_physical_count`, independent room evidence, `ri_random_check`, missing-coverage health; C-24 retained | independent staffing + qualified lock-log import provider + random-check scheduling pending; C-24 migration `20261204103100` adds original-payload replay conflicts, append-only history, eligible-stay checks and durable emergency owner cases, while outage reconciliation + late-evidence review remain pending |
| 3a | C-18 in previous migration; C-17/C-23 session holds represented; no caller-supplied actor trust added | complete cross-surface approval for every adjacent path pending review |
| 3b | `ri_policy` operating mode + explicit `ri_offline_intent` durable holds/original keys | client adoption + replay rechecks pending |
| 4 | additive v2 engine; categories for physical variance, unbooked cycle, cancelled-after-stay, no-show activity, rate floor, deposit, backdating, offline replay, room status, duplicate/void etc.; `20261204104000` migration populates backdated/offline-close/deposit/rate events | configured thresholds + full production-source reconciliation + C-05 approved-override/C-07/C-08 remaining acceptance; see `tests/revenue-integrity/ri-phase4-real-schema-assertions.sql` |
| 5 | `ri_guest_receipt_report`, `ri_guest_report_public`, `ri_record_guest_report`, `ri_verify_receipt`; `ri_whatsapp_outbox`, `ri_queue_whatsapp`, `ri_whatsapp_delivery_event`, `not_configured`; C-11 unchanged | provider/template/credentials/activation pending; C-25 public UI pending |
| 6 | `ri_control_health`, `ri_record_control`, `ri_daily_digest`, `ri_queue_owner_case`; owner cases persisted | daily scheduler + app owner inbox UI pending |
| 7 | explicit disabled `ri_policy` entries for C-09/C-26; numbered receipts left intact | disabled for this operating mode; no reception cash-up/provider/bank reconciliation |
| C-12 owner cases | `ri_owner_case`, append-only `ri_owner_case_event`, independent reviewer check, original evidence retained; later booking linkage does not clear | owner UI + scheduler pending |
| C-13 | `ri_close_night_audit` blocks missing independent count/critical v2 unless independently capable force + reason; appends immutable close snapshot, exception snapshot, roster and resolved exception ids; `control_not_performed` combines health + missing-count evidence once | integration test against full `night_audit_close` + reopen invalidation pending |
| C-14 | `ri_daily_digest` + `ri_control_health`; no silence counts as healthy | app digest view + scheduler pending |
| C-15 | `ri_emit_missing_controls` emits durable owner cases for missing controls | scheduler pending |

## WhatsApp contract (no provider)

`ri_queue_whatsapp(lodge_id, owner_case_id, template_key, payload)` requires active lodge member, explicit WhatsApp consent for destination, durable message key. `ri_whatsapp_delivery_event` is append-only. `status='not_configured'` when no provider. No SMS fallback. `ri_whatsapp_outbox` supports test-double provider names without network. Server-side Edge Function `supabase/functions/ri-whatsapp-send` performs no provider call and returns `not_configured`; it never reports `sent`. No provider credentials in clients.

## Recovery

All migrations are forward-only/additive. Failed disposable application leaves no production effect. After review, forward recover with a new migration; never edit history, `migration repair`, `db pull`, reset, or rollback destructively. Provider disabled means `not_configured`, not success. Unknown/ambiguous sends are retained for reconciliation, never resent with a new key. Original evidence/case/event rows are not overwritten. See consolidated handoff digests.
