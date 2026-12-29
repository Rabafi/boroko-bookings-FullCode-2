# Tsa Bonno Bar Quick Start

Version: **1.5.7**  
Candidate revision: **bar-quick-start-2026.10.06-candidate.3**  
Review date: **06 October 2026**  
Length: **5 pages**

This candidate quick-start is built by the candidate-only layout inputs in `build/build_manual_candidate_v3.py` over the shared ReportLab layout engine. The manuscript and rendered Result/recovery flowables use the same saved-record printing steps.

## Page 1 — opening

If the sign-in screen shows the wrong cloud business, choose **Open saved local Bar** and verify the saved business name before entering credentials. Wait for the local workspace to reopen.

Use this five-page card at the Till. Keep your PIN private. Stop if the business, outlet, operator or payment result is not clear.

When creating a new local Bar, confirm the saved owner email and choose a 4–12 digit approval PIN and a 12–128 character owner password. If asked to resume, use the same saved owner identity and password; do not start setup again or reset the database. Ask support if the saved identity or original password is unknown.

After setup, the app reopens. Sign in with the owner email and password you chose. In the Bar counter workspace, select Menu to add the first product, then select Stock to receive and verify its opening stock. Trading stays paused until the product menu and setup checks are ready. If the menu cannot be checked, refresh it; do not assume it is empty.

## Page 2 — saved receipt printing

At **Who is taking this order?**, choose your name and enter your private Staff PIN, then choose **Unlock Till**. Use Tab or Shift+Tab to move within the dialog. Backspace removes the last digit. Escape closes the dialog when it is not checking the PIN. If attendance is required, open **My Shift**, enter your own PIN and choose **Clock in for attendance**. Use **Staff shift close** for shared-drawer opening and handover.

For a read-only product price, choose **Price check** on the Till card. Close the check to return to the same basket. Stock is not reserved.

For several of the same item, choose **Scan quantity**, enter 1–99 and choose **Arm next scan**. Scan once within 15 seconds and check the basket. Use Cancel to disarm it.

Never collect payment again because paper did not print. Open My sales (cashier's own history) or Manage > Sales (authorized manager/finance access), find the saved record and choose Print receipt. In the overlay, verify the saved receipt number and total, then choose Print receipt. If printing fails, check the selected printer and paper and print the same saved receipt again. Ask a manager or support only if the record is missing, Print receipt is unavailable, or printing keeps failing.

## Page 4 — urgent recovery

Preserve the original attempt and check its named status before starting another transaction. For a timeout or missing receipt, never collect payment again. Open My sales (cashier's own history) or Manage > Sales (authorized manager/finance access), find the saved record and choose Print receipt. In the overlay, verify its saved receipt number and total, then choose Print receipt. If printing fails, check printer and paper and print that same saved receipt again. Ask a manager or support only if the record is missing, Print receipt is unavailable, or printing keeps failing. For a signed-till identity conflict, follow the separate Two tills disagree? steps on page 5.

While payment is running or its outcome is uncertain, Back and Escape keep the payment view open. Check the original attempt using the recovery controls. Retry the saved original only when offered, and ask a manager to reconcile any unresolved result.

## Page 5 — identity conflict

The incoming signed-peer operation is quarantined. The original local operation remains under Waiting for confirmation. This identity-conflict path does not automatically pause its normal sync/replay, create a Failed operations row, or provide quarantine Retry/Clear controls. Keep the original visible; do not repeat the sale or stock action, change the key or clear pending work. An ordinary replay failure is separate and appears in Failed operations; manager Retry preserves the original operation ID and payload, while Clear stops retries and records manager review. Read the persistent Network note under Manage > System Health > Sync & queue > Other tills on this network. App issues > Send problem to support sends a device status summary; share outlet, time and safe reference details only if requested.



## New cloud Bar opening check

If the Till says **Add your first product**, an authorized manager chooses **Add products**, creates products and records opening stock for stock-tracked items. **Products could not load** is a failed read: retry; for access denied, sign out and sign in to the intended business, then contact support if needed. Manage uses a personal PIN, separate from the sign-in password. Use **No PIN yet? Set up My Staff PIN** to create your own PIN while signed in, then return to unlock Manage.

When you switch business or sign in again while data is loading, an earlier load may be stopped. If the app says **The business or signed-in session changed while data was loading**, refresh the workspace and check the business and operator before continuing. A stopped load is not evidence of missing products or missing stock.

## Local Bar · interrupted tab addition

Open **Open tabs** and look for **Saved tab addition**. Choose **Check status / retry original**. The addition may already have committed. If it was refused, choose **Dismiss refused attempt** and review the tab before adding again.
### Local Bar · urgent recovery

In **Ready to trade**, **Unknown** means unverified. Choose **Refresh**. For a blocked or unavailable local service, stop trading and ask the owner to review **Manage > System Health**. If the accounting chart is explicitly blocked, ask an authorised finance operator to review **Chart of accounts**, then refresh readiness.

An owner can defer licence connection and continue within the access already installed. After local owner sign-in, open Ready to trade and resume the licence task. Review consent before connecting. Signed licence import remains available in Settings > Subscription & Access.

Open Manage > Backups & recovery, or Manage > System Health > Backups & recovery. Read Your protection at a glance and follow its next step. If a copy cannot be checked, reconnect the registered drive and choose Check copy status under Protection controls and advanced details. Use I need to recover my Bar if the main PC is lost. Preserve every till and its saved operations. On the replacement PC, check the device time zone and choose the restore time explicitly. If the saved escrow key is unavailable, preserve the candidate and saved request and contact authorised support. Do not start another restore. See the manual for clock-change guidance. Offline recovery help is available at sign-in.

For an approved software update, an authorised manager can open Manage > System Health > Desktop application update. Check online when connected or select a signed local package. Review the version, resolve pending work and follow the backup and installation prompts. Trading remains available offline.


### If a stock count reply is lost

Open Stock and choose Check saved count. Keep the original operation until the local Bar confirms or refuses it. A recorded count does not change stock. A different authorised manager reviews and approves any variance in Review count variances. Recount if stock moved since the observation.

### If a recurring expense reply is lost

Open Manage > Bar expenses > Recurring expense drafts and choose Retry saved recurring action. Do not create a second expense while the result is uncertain. Review each due draft and its required receipt before confirming a posting.


### Product setup review

Use Template for editable defaults, then enter a new identity and choose a stock source. Review matching barcodes, confirm any archived restoration, and check the sale and pack consumption preview. Open Catalogue review and cleanup to inspect items needing attention.

### Local Bar · owner sales briefing

In Manage > Today, choose Publish owner summary and review the confirmation. Owners with verified Accounting access can opt in to expense and profit figures when available. Cloud Sync and an approved owner connection are required. Select the matching To date in the Manager owner view. Retry the saved publication in the same owner session if the result is uncertain.

To connect optional reporting, open **Settings > Subscription & Access** as the owner. Enter the one-time owner connection code, request the connection, approve the Bar in the owner portal, then choose **Enable reporting after approval**. Review status for the last acknowledged delivery.

To connect optional reporting, open **Settings > Subscription & Access** as the owner. Enter the one-time owner connection code, request the connection, approve the Bar in the owner portal, then choose **Enable reporting after approval**. Review status for the last acknowledged delivery.

### If first-owner setup was interrupted

Resume saved owner setup with the original PIN and password. If they are unavailable, preserve the saved setup and contact authorised support.

### Local Bar · planned outlet hours

With Stock & Purchasing Pro, open **Manage > Outlet trading calendar** as owner. Set hours, exceptions, zone, boundary, date and reason. Choose **Preview calendar**, then **Save reviewed calendar**. Retry the saved request if uncertain. Hours are planned.

In the separate Practice window, sign in with the practice owner ID and PIN. Use Reset practice and type RESET_TRAINING to reset Practice only. Choose Close practice window to return to live work.

## Practice and display help

An authorized manager can open **Settings > Training > Open Practice Bar**. Check the amber TRAINING banner. **Reset practice** requires typing **RESET_TRAINING** and confirming. Choose **Close practice window** to return to live trading.

On Sell, use **Full screen** in the top bar and **Exit full screen** to return. Under **More**, authorized managers can switch Quick-add suggestions on or off. **Cancel** on the manager PIN prompt leaves Manage locked. A failed operator PIN or a locked Till requires a valid operator PIN or fresh sign-in. Use **Unlock with manager PIN** to try again.

### Local Bar · device and receipt checks

Open **Manage > System Health > Devices**. Choose **Find devices** to refresh the local printer and display list. Review any suggested printer before selecting it, then save the printer and paper settings. Choose **Preview receipt** to inspect the sample. Preview does not print or verify the printer. Choose **Identify** beside a display to match its temporary number. Check scanner input with a product label. Keyboard input can also pass this check.

On site, check the actual printer and paper, print a saved receipt and verify its number, scan a product label in Sell without completing a sale, and confirm the customer display. Arrange drawer and terminal checks with the installer. Record physical results separately.

The owner can configure receipt email in **Settings > General & receipts > Receipt email delivery**. Enter the SMTP password when saving. If status is unavailable, refresh and check the local Bar service. Keep the password out of support messages.
