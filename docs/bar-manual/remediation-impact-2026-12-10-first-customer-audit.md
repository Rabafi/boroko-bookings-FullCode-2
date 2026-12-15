# Manual impact assessment — first-customer audit pass (2026-12-10)

Internal assessment per AGENTS.md Bar customer documentation rule. Customer PDFs,
quick-start and screenshots are **deferred pending owner approval** (plan §2 deferrals);
no customer-facing PDF was changed in this pass.

## Customer-visible changes requiring manual updates before release

1. **My Cash-up (Local Bar)** — same screen and blind-count flow, but submission is now
   one atomic local handover. A returned cash-up now offers **“Open returned count”**
   to correct and resubmit the original count. Manual: describe returned-count
   correction and “keep the original count if the result is unconfirmed; never enter a
   changed amount” guidance.
2. **Local Recovery → Advanced promotion** — forced promotion is now shown as
   **Unavailable** with a plain reason (verified fence proof required). Manual:
   recovery chapter must say owners keep every server stopped for trading when the main
   server is lost and must not expect self-promotion from this screen.
3. **Local Recovery page** — new “Protection at a glance” cards (local backup / second
   copy / optional cloud) with next actions. Manual: add the check → create → verify →
   copy sequence and the meaning of “saved locally, waiting for conditions” for cloud.
4. **System Health (Local Bar)** — queue now shows unsettled local operations with
   per-operation Retry (no Clear); audit trail reads from this Bar; scanner verification
   is saved on this Bar; “get help” saves the request on this Bar for manager/owner
   review (not sent automatically); mesh section no longer shown locally. Manual:
   update System Health and device-check chapters accordingly.
5. **Subscription & Access** — trial/licence states are now shown distinctly
   (trial days remaining, perpetual, dated expiry, expired/locked) with refresh/import
   actions available while locked. Manual: describe locked-Bar licence repair.
6. **Sell / card machine** — when a bridge is configured in device preferences, Local Bar
   now offers “send total” from authenticated device settings; otherwise manual card
   entry wording remains. Manual: conditional wording only; never describe a sent total
   as a completed payment.
7. **Table setup (floor workspace)** and **kitchen analytics alias** — table setup works
   from the local Bar database; kitchen analytics shows a restaurant-only unavailable
   message locally. Manual: note analytics is Restaurant-only.
8. **Staff PINs** — a PIN already used by another operator on the same Bar is now refused
   when setting/creating/resetting PINs. Manual: add “choose a different PIN” guidance;
   existing duplicate PINs need owner reconciliation (do not promise automatic fixing).

## No manual update required

- Internal contract/allowlist/staging-gate/lockfile repairs, period-close parity SQL,
  structured product-save errors (same wizard screens/messages), Releases row-product
  fix (Command Central internal), scanner-verification persistence plumbing.

## Second-pass additions (Q2)

- **Subscription & Access gate:** trial and licensed Bars now correctly open enabled add-ons; expired Bars see a distinct expired message with licence refresh. Manual: describe trial-includes-add-ons and expired-lock behaviour.
- **Accounting screens (Chart of Accounts, AP, statements):** work from this Bar’s local database in Local Bar mode; bank reconciliation, budgets and tax working papers show an explicit “not yet available on a local Bar” message instead of hosted screens. Manual: update Accounting chapter per screen.
- **Card payments:** a sent total is never described as paid — approval requires terminal evidence; unresolved attempts must be checked/reconciled before charging again. Manual-entry references are labelled operator-confirmed. Manual: describe check-again and manager-reconcile actions.
- **Tax setting:** field is now a percentage (“Enter 14 for 14%”). Manual: update the tax-rate field guidance.

## Second-pass follow-up additions

- **Staff sign-in:** the sign-in screen now offers **Staff sign-in** (your name as set up + Staff PIN) beside owner sign-in, with the selected Bar still visible. Manual: describe staff sign-in, wrong-name/PIN lockout behaviour, and that no manager needs to be present.
- **Till handoff:** a signed-in bartender can unlock Sell for another bartender (picker + their PIN); the serving operator is shown. Manual: describe Unlock Till handoff and that the previous basket/pending work is not inherited.
- **Cash models:** shared-drawer outlets no longer ask for a personal opening float in Sell/My Shift — open the shared drawer in Staff shift close, then each operator starts/resumes their own till shift on unlock. Personal-bank outlets keep “Start shift for [name]” with an explicit float (including 0.00) after sign-in/unlock. Manual: rewrite shift-start sections per model.
- **Full screen:** small expand icon at the top-right of Sell and of the customer/bar displays only (F11 on those screens). Manual: one line in the Sell/display chapters.
- **Card payment choices:** cashiers explicitly choose automatic send vs manual entry (operator-confirmed). Unresolved card attempts must be re-checked or manager-reconciled before charging again. Manual: describe the choice and reconciliation.
- **Subscription warnings:** trial and paid-licence states are shown separately; add-on toggles are owner-only display preferences. Manual: update the Subscription chapter.

## Round-five additions (Recovery overhaul, card journal, trial remainder)

- **Local Recovery page:** one header (Bar name + Refresh status), four protection cards (Backup on this PC / Copy on another drive / Standby PC / Cloud backup) each with one status and one action, an inline cloud setup stage (Create or sign in → Verify email → Link this Bar → Create first backup, only the current step shown), and a "Recover this Bar" section (main server failed / replacement PC). When cloud backup is not set up, the page only says so and that trading is unaffected — no email/password form and no technical diagnostics (those sit under "Details for support"). Manual: rewrite the Local Recovery chapter and retake screenshots; the unconfigured cloud state must show "Cloud backup hasn't been set up for this Bar. Your till can still trade. Ask support to complete backup setup."
- **Card payments:** a saved card attempt whose record is unreadable now blocks all card completion (including manual entry) until checked/reconciled, and manager reconciliation after a restart uses the saved attempt record. Automatic card approval is also recorded in the local Bar authority before the sale. Manual: extend the card-payment troubleshooting steps accordingly.
- **Trial after purchase:** if a Bar buys a licence during its trial, trial add-ons remain available until the trial ends, then only purchased add-ons remain. Manual: one sentence in the Subscription chapter.

## Round-six additions (EV-317 status reads and viewport)

- **Local Recovery status:** when a status check cannot be completed, its card now says unavailable with "Try again with Refresh status above — if it still fails, send the support code from Status details for support." Each failed check (recovery status, backup list, readiness) is labelled separately under "Status details for support." Manual: describe the support-code step for owners.
- **Audit reason:** there is no longer a reason field at the top of Local Recovery; choosing Back up now / Copy / Verify / Save keys or exports asks for the audit reason (at least 8 characters) as part of that action. Manual: adjust the recovery-action steps.
- **Layout:** the System Health hero Refresh is hidden on the Local Recovery tab (use the tab's Refresh status), and backup packages/history, point-in-time verify, keys and coverage sit under "More recovery details." Manual: retake Local Recovery screenshots.

## Round-seven additions (database recovery, disk warnings, reporting)

- **If the database stops:** the sign-in screen now shows what is happening ("Local database is restarting", with a progress bar) and restarts it automatically; saved sales are preserved. No action is needed unless the screen asks you to start the “BarLocalPostgreSQL” service in Windows Services. Manual: add a short recovery note; remove any older "contact support if the database is down" steps that contradict it.
- **Low disk space:** the sign-in screen warns at under 2 GB free and blocks trading at under 256 MB free to protect saved data. Owners should copy recovery backups to another drive from System Health → Local Recovery when warned. Manual: add the warning thresholds and the copy-backup remedy.
- **Completed-sales reporting:** Settings → Subscription & Access gains a separate "Completed-sales reporting" section (licence ≠ reporting ≠ cloud backup). It shows Not set up / waiting for acknowledgement / Active, and only the owner can save a receiver address and enable it. Manual: new short section; stress that a licence does not turn reporting on.
- **Recovery keys:** key export now lives under "Offline recovery export (host unavailable)" → "Recovery keys and till exports for the replacement path"; cloud restore still uses the recovery account (no key file needed). Manual: move the key-export steps to the offline/replacement chapter.

## Round-eight additions (self-healing, disk pause, single-use card approvals)

- **Automatic recovery:** if the local database stops, Windows restarts it automatically and the POS shows progress in a banner — staff do not need a terminal. Manual: replace any "start the service yourself" recovery steps with: wait for the banner to clear; only if it stays for several minutes, ask support/owner to check the “BarLocalPostgreSQL” Windows service.
- **Low disk:** warnings appear at sign-in and during trading; under 256 MB free, sales/commands pause with a clear message until space is freed (backups can still be copied in Local Recovery). Manual: add thresholds + remedy.
- **Card approvals:** one card-machine approval now authorizes exactly one sale/tab settlement and cannot be reused for a second sale. Manual: adjust card-payment troubleshooting ("send the total again for this sale").
- **Reporting means acknowledged:** “Active” in Completed-sales reporting now means the receiver has acknowledged uploaded sales — a successful local send with nothing uploaded still shows “waiting for acknowledgement.” Manual: clarify in the reporting section.
- **Fewer manual refreshes:** Sell, stock, cash-up, customer and control screens now retry failed loads automatically; a Refresh button remains where useful. Manual: remove "press Refresh" instructions that no longer apply, keep them only as backup.

## Round-nine additions (review items 1–7)

- **Disk warnings can be collapsed:** the amber low-disk warning can be collapsed to a one-line “Low disk space — Show details” during the session; it re-expands automatically when space recovers, and the critical (red) warning never collapses. Manual: describe Show/Hide details.
- **Backup-drive fullness never pauses trading:** only the database drive can pause trading; a full backup drive shows a note on the Local Recovery backup card instead. Manual: clarify the two messages.
- **Card approvals are exact:** one approval authorizes one specific sale or tab settlement (amount, currency and approval reference checked at commit); a mismatched attempt is refused without being used up, and the correct retry still works. Manual: adjust card troubleshooting wording.

## Round-ten additions (review items 1–7)

- **Disk warnings:** the amber low-disk warning can be collapsed to one line during the session (“Show details”); the critical warning cannot be collapsed and pauses trading. A full *backup* drive only warns in Local Recovery — it never pauses trading. Manual: describe both messages distinctly.
- **Card approvals are tied to the exact sale/tab:** an approval recorded for one tab/sale (amount, currency, reference) cannot settle another, even at the same price. Manual: adjust card troubleshooting ("send the total again for this sale" only via re-authorization at the terminal).
- **No manual operation changes** for the silent-refresh and reporting-provenance fixes beyond earlier rounds.

## Round-eleven additions (EV-323 verification)

- **Card approvals are tied to the exact tab/sale:** an approval recorded for one tab cannot settle another tab (or a counter sale), even at the same price, and a refused attempt never uses the approval up. Manual: adjust card troubleshooting wording from round ten accordingly.
- **No other manual changes** for the Sell outlet/roster independence, reporting-claim atomicity, or reconnecting-copy fixes.

## Release gate reminders

- Update customer manual/quick-start screenshots for the items above **before** release,
  verify the approved manual + quick-start are packaged with `hospitality-pos`, and that
  ordinary Bar users can open/save both guides offline (`docs/bar-manual/maintenance.md`,
  `document-manifest.json` checksums). None of that was done in this source pass.
