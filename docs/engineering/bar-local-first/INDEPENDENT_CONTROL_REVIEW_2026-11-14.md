# Independent Control slice review — 14 November 2026

Scope: user-posted partial implementation checkpoint `df602c5aa9438027ff99205dd1cda1c1fdf93210`. This is an incremental review, not final acceptance of the local-first plan. **PARTIAL: two recovery defects reproduced.** Original page reuse/local command wiring is present; rendered incident recovery is not accepted.

## Verified changes and limitations

The commit exists, contains seven scoped files and mounts local Control logic inside the existing `HposControl.jsx`. Local reads use `control.templates.list`, `control.checklists.list`, `control.incidents.list`; start/item completion and incident creation/resolution call local command contracts. Local alerts explicitly say unavailable and no longer assert overall readiness from their absence. Cloud branches remain distinct; this review did not execute Restaurant acceptance.

Current HEAD and locally stored `origin/codex/lodge-event-invoices-20261106` both equal `df602c5a`. This verifies local tracking-ref parity, not a fresh network read of the remote. The commit is not on the differently named `codex/bar-local-first-continuation` branch tip. No reviewer push/fetch was performed.

Independently executed:

`node --test tests/bar-local/hpos-control-api.test.mjs tests/bar-local/normal-hpos-local-routes.test.mjs services/bar-local/tests/contract-control.test.mjs`

**19/19 pass**, no skips, 340 ms Node test duration. This consists of adapter, source-route and contract-validator checks. The contract test is not a PostgreSQL test; no service test database or installed service was used. Renderer typecheck and build success in the author report were not independently repeated because no relevant compiler/build failure was found and runtime recovery probes supply the missing evidence.

## C2 — P1: edited incident silently omitted after an ambiguous first send

Source: `src/renderer/src/components/hospitality-pos/bar-local/hposControlApi.js:21` (persisted incident key selects `retryOperation`, ignoring newly supplied payload); `src/renderer/src/components/hospitality-pos/HposControl.jsx:411` and `:467` (editable modal, generic success/close).

Executed actual original React Control component through esbuild and installed headless Chrome with synthetic in-memory bridge responses. Reproducer: `evidence/independent-2026-11-14/control-recovery-probe.mjs`, run from repository root with Node. No authenticated service or database is involved.

1. Open Incidents → Log incident. Submit title `Incident A: broken glass`.
2. Bridge returns outcome unknown; the component shows retry guidance but keeps the same editable form.
3. Change title to `Incident B: unattended fire`, submit again.
4. Adapter retries A's persisted operation ID; bridge confirms that original operation. The form closes and displays `Incident logged for manager follow-up.`
5. Asserted only **one** command was sent, containing **A**. **B was never submitted**, despite the edited form receiving generic success feedback.

Probe output:

```text
REPRODUCED C2: original rendered incident form accepts changed Incident B, retries Incident A, then closes with success; Incident B was never sent.
{"firstDescription":"Incident A: broken glass","commandCount":1,"retryCount":1,"cloudCalls":0,"pageErrors":[]}
```

The synthetic bridge deliberately controls the uncertain/committed responses; this establishes the actual UI/adapter behavior, not real database idempotency. Risk is omission of a safety/operational incident, not proven corruption of the original committed record. Recovery must visibly identify/freeze the original unresolved payload, offer explicit original-operation retry, and preserve separately edited/new incident content for deliberate later submission. Cover reload and modal cancel/reopen; generic success must never imply newly edited content was saved.

## C1 — P2: pre-journal rejection creates a persistent phantom retry

Source: `hposControlApi.js:24` persists ID before `bridge.command`, then always uses retry on any existing key; catch does not reconcile `UNRESOLVED_OPERATION`/missing intent. Actual client `src/main/bar-local/client.js:1019` performs readiness/auth/envelope checks before journaling; `:1059` rejects unrelated unresolved work before `createIntent` at `:1066`. Its `retryOperation` at `:1077` rejects missing durable intents with `OPERATION_NOT_FOUND`.

Same diagnostic invokes the real adapter with a controlled `UNRESOLVED_OPERATION` pre-dispatch refusal, then recreates the adapter against retained synthetic storage and returns the real client's missing-intent error on retries. Asserted commands=1, retries=2, pending key still present. Thus resolving the genuinely earlier operation cannot make this Control action dispatch: future clicks keep retrying an ID never journaled. No customer journal was read or changed.

```text
REPRODUCED C1: pre-journal refusal leaves a persistent phantom operation; retries cannot dispatch after recovery/reload.
```

Required correction: reconcile against protected main-process journal/receipts and distinguish proven not-submitted state from unknown transport outcome. Retain exact payload/ID for uncertain work; do not manufacture a fresh ID to mask the error or discard potentially submitted work. Cover unrelated pending intent refusal → resolve earlier intent → safe original Control recovery, reload, and storage failures. The diagnostic intentionally reproduces bugs and must not be counted as feature acceptance.

## Evidence and follow-up

Reviewed unmodified committed file hashes:

- `hposControlApi.js`: `ABF0E9969E5DB738F72BCBB34A4698350F7465D8EF9A02953CD767717362DE39`
- `HposControl.jsx`: `C2380244E7B533724C5DC527070180894E1CFDAAB02826A0E662026C2E9EA5E2`

User's standing explicit direction to implement in Luna's existing chat was followed: the precise two findings, reproducer and bounded correction/acceptance requirements were successfully sent to `01a158f2-c8e3-7fd3-a7c8-567ce4a2310f`. No product edit, live app interruption, credential entry, customer mutation, DB cluster, hosted action, cleanup, commit/push or extra chat/automation occurred. Temporary browser/server processes belonged only to this synthetic probe and were closed by its cleanup.

Software completeness: **PARTIAL**, these Control recovery paths fail independent acceptance; previous whole-plan gaps remain open. Customer readiness: **not established**; running saved installation has not been verified against this source. Pending local alert feed is truthfully documented, not treated as a pass or newly invented failure. PDFs/guide packaging, hosted work and physical multi-PC qualification stay deferred. Manual impact: internal review only; implementation needs to record recovery guidance impact. Continue the existing monitor; this slice does not close the takeover.

## Subsequent 14 November follow-up — bounded recovery closure

The current uncommitted worktree supersedes the reviewed adapter/UI for C1 and C2. It saves complete prepared operations and separate incident drafts through a main-process OS-encrypted recovery store, reconciles open intents before dispatch, refuses changed payload reuse, and presents explicit original-incident recovery alongside separately edited draft content. EV-251 records this continuation; HEAD remains `df602c5a`, so do not describe these follow-up fixes as committed or pushed.

Independently executed `node --test tests/bar-local/hpos-control-api.test.mjs tests/bar-local/control-recovery-store.test.mjs tests/bar-local/hpos-control-recovery-rendered.test.mjs`, setting `BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH` to installed Google Chrome. **10/10 pass**, no skips, 14,920 ms total test duration. Includes pre-journal refusal recovery with unchanged operation ID, uncertain A versus changed B payload separation, encryption/storage failure refusal, and actual original React incident modal close/reopen → explicitly retry A → keep B → separately submit B. The synthetic browser bridge records no hosted calls. These checks close C1/C2 at their exercised adapter/store/rendered boundaries; they do not establish real service-journal IPC, OS DPAPI, browser reload, operator switching, installed-app or database acceptance. The old diagnostic deliberately expects the original bugs and must not be counted as a failing regression against the changed bridge.

Tested hashes: `hposControlApi.js` `0A8FED51AC86FBC4FAAC27BA13EBC83C56A5C2F3A6CA128AE5D3782E1F570A4C`; `HposControl.jsx` `5C9AA4B960C46366864820F1BE7CC804CEE2612B1389ABA7E9D72504BC2CDD4A`; `controlRecovery.js` `2C15F1C75F86DFEFE0678C87B7594AD8EFDF432E7B1CD69C26B8E4F87C299EB7`.

Latest successful compact snapshot reset the cursor to `75d1cad0-025c-4af8-be6e-9850acbce83c:1`; active Luna turn `01a1d947-7d86-7f32-a1f7-965fe2a88f7c` is in progress. No completion or request for action was returned. Preserve this cursor rather than reverting to the previous failed snapshot or old checkpoint cursor.

Remaining source-confirmed work includes same-window neutral chooser/switching; shared drawer/PIN handover; Stock Pro combos/prep/variance and lot allocation/remaining quantities; local General Ledger mutations and other incomplete accounting/workforce/multi-outlet workflows; local alert feed; actual desktop application updates; installed saved-service repair and backup/restore/recovery/training plus complete original-plan acceptance. PDF/hosted/physical-PC tasks stay deferred. No customer data, running app or database was touched by this follow-up. Overall software remains PARTIAL.
