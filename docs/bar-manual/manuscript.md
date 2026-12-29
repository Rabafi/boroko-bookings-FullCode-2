# Tsa Bonno Bar Customer Manual

Documented version: **1.5.7**  
Review date: **06 October 2026**  
Candidate revision: **bar-manual-2026.10.06-candidate.3**  
Operating mode: **Bar**  
Example outlet: **Main Bar**  
Example currency: **P**

This editable manuscript is the customer-facing content source for the ReportLab layout in `build/build_manual.py`. It is intended for owners, managers, cashiers, bartenders, stock controllers and finance users.

## Using this guide

For direct printer and card bridge setup on a local Bar, use the device’s local IP address or a local device path. Public addresses and redirected bridge requests are unavailable. If a bridge is refused, check the address with your installer before testing again. Use the bank terminal manually when no supported local bridge is available. Legacy local Bar tills do not send automatic card payments or bridge tests.

### Saved local Bar and interrupted operations

If sign-in shows the wrong cloud business, choose **Open saved local Bar** and check the business name before entering credentials. Wait for the local workspace to reopen. Use Switch business if the saved name is not the one you expect.

If a split or transfer says local storage could not be read or a damaged record could not be quarantined, stop that action. Keep the original local data. Restore storage access or contact your authorized support person, then check the saved operation again. Do not start another split or transfer while the outcome is unknown.

### Previewing product margin

In the Bar Till, use **Price check** on a product to request its current local quote. The check shows the quoted total and the last checked stock quantity when available. Close the check to return to the unchanged basket. It does not reserve stock. If the quote cannot be verified, check the shift and product setup before relying on a price.

To scan several of one product, choose **Scan quantity**, enter a whole number from 1 to 99, and choose **Arm next scan**. Scan the product once. The quantity applies to that scan only and expires after 15 seconds. Cancel the armed quantity if you change your mind. Check the basket before taking payment.

For a signed licence file, open **Settings > Subscription & Access** as the owner and import the file. Local backups and the offline recovery kit remain available. Licence connection requires the approved Cloud Sync licence policy and a configured service.

In the product wizard, a similar-name suggestion can open a template for review. Enter a new product name and choose its stock method explicitly. Check any barcode match, including an archived product, before saving. Similar names remain separate products.

In Products, open the product editor and expand **Preview cost and margin**. Enter the landed cost and the number of saleable units, select the selling price tax basis, and enter the target margin. For a tax-inclusive price, enter the applicable tax rate. The preview uses the price in the editor. Review the suggested price and change the price field yourself only if authorized. Missing or invalid inputs leave the preview unavailable.

Each procedure states its purpose, what is needed first, where to go, the numbered actions, the result to check, and the safest recovery action. A shared Till still requires each operator to use a private PIN. A missing option usually means the role, outlet or package does not allow it; ask a manager or Tsa Bonno support to check access.

Money safety rule: **Preserve the original attempt. Check its status in your own My sales history or, with the right access, Manage > Sales. Print the same saved receipt if needed. Use Retry original only when the original-attempt banner explicitly offers it. Confirm the result before starting another transaction. Never change an operation key, repeat an uncertain payment, or clear pending work.**

If payment is in progress or its result is uncertain, Back and Escape keep the payment view open. Wait for the result or use the displayed recovery controls to check the original attempt. Retry only the saved original when offered. Ask an authorised manager to reconcile an unresolved result before taking another payment.

## Find what you need

- Owner: setup acceptance, cash-up, reports, packages, backup and support.
- Manager: staff, permissions, approvals, corrections, stock, cash-up and close blockers.
- Cashier or bartender: shift opening, Till unlock, selling, payment, tabs, receipts and handover.
- Stock controller: products, deliveries, counts, breakage, availability and movement history.
- Finance user: cash-up review, expenses, supplier bills, ledger, reconciliation, payroll and statements.

## Part A — Welcome

The Bar workspace rail exposes Sell, Open tabs and Products. Stock counts, Cash & close and the Sales report live under Manage: choose Manage at the bottom of the sidebar and enter your manager PIN (managers and admins only; unlocked for 15 minutes on that device; works offline after the team list has synced once on that computer). Search results that open a Manage page ask for the same manager PIN. Essential terms are Till, outlet, shift, basket, tab, tender, pending and unavailable. The first-sale path is: confirm setup, open the shift, unlock the Till when asked, build the basket, choose the tender, confirm the completed sale and keep its receipt reference.

## Part B — Install and configure

For a cloud Bar, use a verified Tsa Bonno installer and a supported Windows computer. Sign in with the business account supplied to the customer, choose the approved business and outlet, confirm Bar mode, review currency/date/receipt details in Manage > Settings, create products and packs, set opening stock, create staff in Manage > Staff accounts, and open Manage > System Health > Devices & displays to work the numbered setup steps in order: receipt printer (pick a detected Windows printer, find network printers, or enter the direct-print target), cash drawer (tick Manual drawer for a drawer with no printer — it opens with the key), barcode scanner (one real scan), pinned screens, and card machine (Manual works with any bank machine; bridge mode needs the bank's till-integration address) — then Save and use Test all devices. Pin the customer display to the guest-facing monitor so it reopens there after restart, and optionally tick Open customer display on startup.

The setup acceptance check is complete when a demonstration operator can open a shift, make a demonstration sale, find it in Manage > Sales report, print a readable receipt, find an open tab and explain the closing path.

For a new Bar on this computer, the owner first confirms the saved owner email, then creates an owner PIN of 4–12 digits and a password of 12–128 characters with no spaces at either end. Confirm the password before finishing. The PIN is used for in-person approvals; the email and password are used for owner sign-in, including offline sign-in. If setup asks to resume, keep using the same saved owner identity and original password: do not start a second setup or reset the local database. If the saved email or original password is unknown after setup has started, stop and contact support. While setup is unfinished, the raw password is not retained; after account creation, Bar stores a protected sign-in check rather than a readable password.

After the app reopens, sign in with the owner email and password you chose. A new local Bar starts with an empty menu. In the Bar counter workspace, select Menu and add the first item with its code, name, selling price and tax percentage. Save the item, then select Stock to receive and verify its opening quantity. Trading remains paused until the menu contains an active item and setup checks pass. A failed menu check does not mean the menu is empty: refresh the menu and confirm it loaded before adding the first item. Do not open a shift or retry a sale to clear a setup warning.

## Part C — Run a shift

Open the shift by typing the Opening cash float explicitly — type 0.00 when starting with no cash — and choose Start my shift. An empty float never starts a shift. If the Till asks, choose Unlock Till, select the operator in Who is taking this order?, enter Staff PIN and choose Unlock Till. With a keyboard, use Tab or Shift+Tab to move within the dialog, select your name, type your private PIN and choose Unlock Till. Backspace removes the last digit. Escape closes the dialog when it is not checking the PIN. A wrong Staff PIN says to ask an admin to reset it in Staff Management. Each operator sets their own PIN in My Shift > My Staff PIN while signed in (profile menu > My Staff PIN; admins keep the Staff Management override); if the current PIN is forgotten, ask an admin to reset it. On Sell, build and correct the unpaid basket before payment. My Shift shows a handover for the open shift: completed sales count, open tabs, waste since the shift started, and cash-up state — counts and names only, never takings.

On a shared terminal, choose Unlock Till, select your name and enter your private Staff PIN. The PIN establishes your signed-in operator. A failed PIN or locking the Till keeps it locked until a valid operator PIN or fresh sign-in succeeds. Open My Shift and, when attendance is required, enter your own PIN and choose Clock in for attendance. If your name is missing, close and reopen Unlock Till after a manager checks the staff account. Use Staff shift close for shared-drawer opening and handover. The first person on shift is taken straight to the Shared drawer tab. A shared drawer opens once per outlet per day: count the starting float, enter who counted it, and open. Sellers then clock in and out freely with no personal cash-up — all cash goes in the one drawer. Record drops to the safe and paid-outs (paid-outs need a reason) as they happen, each proven by the operator's own Staff PIN entered on the drawer card itself, and record a handover count whenever sellers change hands (handovers move no money). The Till shows Drawer not open and refuses sales while no drawer period is open. People who never touched the Till clock out without a cash-up from the Shift tab.

Pin fast sellers with the star on a product card; pinned items gather under the ★ Favourites filter and measured best sellers gather under Top sellers. Change a basket line with −, +, or by typing the quantity directly. A removed line can be restored with Undo. Clearing the whole basket asks for confirmation first. Touching the basket again after a failed payment clears the old error so the next Pay is judged fresh. An empty basket offers Same again to repeat the last sale (unavailable lines are skipped and named) and, where pool tables exist, Pool night to add every table at once before typing each box cash. Finished products grey out by themselves with Finished — out of stock and refuse extra taps (Only 2 Heineken left); the Till re-checks counts quietly after every sale, and the server still refuses any over-sale at Pay. Low badges such as Only 2 bottles left appear on cards running low; they are guidance only and never block a sale.

For Cash, enter the cash received before Pay works — tap Exact, P20, P50, P100 or P200, or type the amount received. Pay stays blocked while the box is empty so every cash receipt carries received and change. The Till shows the change due, prints it on the receipt, and leaves it big on the guest screen so the customer sees it without crowding the till; the receipt also says to close the cash drawer. The sale itself always records exactly the amount due, and the extra is change, never extra revenue. Card and Mobile money are collected through the approved external provider. Manual card mode works with any machine: charge the card on the machine as usual, then enter the machine approval code at the Till (optional). Where the supplier has fitted a bridge, a manager can enter the provider and bridge address in System Health > Devices & displays and the Till offers Send to card machine, which fills the approval code automatically — the sale itself is still confirmed with Pay and never charges twice. A missing printed receipt is not a reason to collect payment again. If the completed-sale POS Receipt overlay is open, choose Print receipt. For an older saved sale, use Sell > My sales as a cashier or authorized Manage > Sales as a manager/finance user; follow the saved-record procedure on page 19 or page 42. Verify the saved receipt number and total in the overlay before printing. If paper does not print, check the selected printer and paper, then print that same record again. Ask a manager or support only if the record is missing, Print receipt is unavailable, or printing keeps failing. Reprint last receipt in an empty Sell basket also prints the last receipt on this terminal.

## Part D — Tabs and corrections

Create and name a tab from Sell, reopen it through Open tabs > Resume tab → to keep selling, or choose Settle to reopen it with payment already open. With two tills on one network, stock counts include the other till's unsent sales (the Till says so and plays it safe until they send), and a tab being settled on the other till shows Settling on the other till — wait a moment instead of paying twice. The Till's Open tabs count always matches the Open tabs page (same server read, refreshed while you sell). Resume and Settle are different actions: resuming never charges. Confirm the owner and outlet; a resumed tab shows Ready to continue, or Tab changed — refresh required when it must be reopened from Open tabs. Split uses Split, Number of checks and Split checks. Transfer uses Transfer waiter, Active waiter for this outlet, Choose waiter and Transfer waiter. Final settlement uses Record payment & close tab.

If a split is uncertain, use Open tabs > Unresolved operations > Check status, then use Retry original only when that split record says it is safe. If a transfer is uncertain, check its transfer record in the same view. Settlement uncertainty is separate: check Manage > Sales report or My sales for the original settlement and use Retry original in Sell only when the original-attempt banner shows it. Do not repeat an action from memory.

An unpaid basket edit, a recorded-sale correction/void, a stock return and a money refund are different events with different records and approvals. The operator requests a correction from My shift > Request sale correction, completes Reason and detail, and asks an authorised approver to enter the Authorised approver PIN and choose Ask approver to confirm. The request does not itself return money.

On Bar Sell, use Tab to move to a product card and Enter to add it. The focus outline stays inside the card. Long product names wrap so the full label remains visible. Tab again to reach the favourite control.

## Part E — Products and stock

Add a product and its stock in one flow from Products > Add product or Manage > Stock counts > Add stock item: name, shared category, selling price and optional barcode first then the counted stock behind it (create matching stock, or link existing stock), the counted unit, outlet, opening quantity and low-stock threshold, then optional 6/12/24 packs with their own barcodes. A new product sells at the Till only after its catalog publication completes: Products keeps pending saves with Retry this save, and a Till sale blocked by a stale menu says to refresh explicitly — nothing is charged for the blocked attempt. The review line states the depletion plainly, for example one sale removes one bottle and a 6-pack removes six bottles. Saving twice or after an interruption never duplicates the product: an interrupted save can be retried from Products, where waiting saves show Retry this save. A product or stock name can only be used once: if a save is refused because the name already exists, use the existing product instead of saving a second one. Deleting a product removes it from the Till; a product with sale history is archived instead so reports stay intact. When nothing else sells or uses its stock, the stock item is delisted from Stock automatically while its movement history is preserved for audit, and the freed name can be used again. Stock linked only to archived products is hidden in Stock by default to reduce clutter — tick Show archived to audit, count or receive it; its history stays available. Editing reuses the same flow but never replays opening stock; use Receive or Count for quantity changes. Items counted but not sold directly use the Stock only choice. Recipe-linked items show their stock setup as read-only and keep their ingredients management in Stock & Purchasing Pro.

Use Manage > Stock counts > Receive delivery for stock that physically arrived, or choose Receive on a product card to jump straight to receiving its linked stock. Products names finished items itself: counted products at zero carry Out of stock, low ones carry Only X left with the on-hand count on their stock line, and the header counts them. Use Count for one item or Count All for a full list. Type 0 when the physical quantity is zero; an empty field is not zero. Record breakage or wastage as the supported stock event. Mark a product unavailable only when it should not be sold. Use the Waste action on a stock row for burnt or spoilt food, breakage, spillage or expired items: enter the wasted quantity with a reason and note, and the removal is recorded as one auditable movement.

Simple food can consume weighed ingredients without the recipes package: count Potatoes in kilograms with an opening quantity such as 10, then set the Fries product to consume 0.3 stock units per sale so each sale removes 0.3 kg. Sizes and extras (Small/Large, fillings) are modifier groups: the product wizard shows which groups cover the chosen category, and Till offers them at sale time instead of needing duplicate products. A 6-pack works for portions as well as bottles: a 6-pack of fatcakes removes 6 portions. Pack sizes stay 6, 12 and 24.

Food cooked in-house by the tray, such as hundreds of fatcakes a day, can skip stock entirely: choose No stock tracking when adding the product. Sales record revenue only and deplete nothing, so mark the product unavailable yourself when the tray runs out. This choice is not available for recipe-forced sections.

Each pool table is one product in the Pool category: name it Pool Table 1, Pool Table 2, choose Pool, keep price P1 and choose No stock tracking with no packs. Price must stay P1 so the quantity typed at the Till equals pula collected. Add one product per physical table; when a table is broken mark that table product unavailable. A table created earlier with stock attached keeps selling at the Till, but delete it in Products and re-add it as Pool with No stock tracking when convenient so its old stock does not linger.

Worked example: 48 opening bottles + 24 received − 19 sold − 2 broken = 51 expected. A physical count of 50 gives a variance of −1 bottle.

## Part F — Cash-up and reports

Cash & close is part of the base Bar workflow; the Accounting add-on is not required for Bar cash-up. The operator opens My Cash-up, enters Physical cash counted (P), and chooses Submit cash-up for review. A manager opens Manage with the manager PIN, then Cash & close, chooses Refresh, reviews Expected cash, Counted cash, Variance and Cash-up evidence, then chooses Return for correction or enters the Manager PIN and chooses Approve & close shift. Unavailable evidence is not zero activity.

One shared drawer closes once per outlet per day: Cash & close > Drawer close, count the drawer blind (no expected total is ever shown, not even to managers) and submit. A manager reviews it against the server total on the same page and approves or returns it with a correction note; approval closes the period and quiets empty Till shifts. Cash & close also holds the outlet cash question: How this outlet counts cash switches between One shared drawer and Separate pouches (admin only, and only with zero open Till shifts, drawer periods and reviews).

Manage > Sales report supports From and To dates, receipt/tab/operator/tender search, completed and exception review, historical receipt printing from a row or Receipt & audit trail detail, and supported exports. Cashiers can print their own historical sales from My sales. The shared POS Receipt overlay prints the saved receipt and does not record a sale, payment, void or inventory movement. My sales always shows your saved figures; until the server confirms them they carry a * estimate mark (last saved on this device, not confirmed totals), and corrections still need confirmed figures. The Sales report also carries a Waste card: quantities wasted per item with the top reason for the selected period, taken from the Waste actions only. The local Bar Slow movers card reviews stocked items with no direct product sale or return recorded in the selected window. Choose 14, 30, 45 or 90 days and use Refresh review to reload. The default is 45 days. A missing sale date means the history age is unknown. Recipe use, stockouts, and opening history are unverified, and on-hand quantities may include held or expired stock. Review the physical stock before acting. The card does not place orders or change stock. A Pool tables card shows each table separately with its collected cash for the period plus an All pool tables total: at night add each table product to one counter sale, type the cash from each table box as its quantity (Table 1 P80 = quantity 80), then Pay cash once. Pool tables pay Cash only: card, mobile money, split and account charge are disabled for a sale holding Pool lines, and the basket keeps one compact row per item with a small quantity box so several items fit without scrolling. Costed waste stays in Stock & Purchasing Pro. The Excel export adds Waste Summary and Waste Detail sheets and the PDF adds a waste section with the same quantities; the JSON companion carries the same waste dataset. Cashier cash-up and Accounting close are separate records.

## Part G — Optional packages

Stock & Purchasing Pro adds supplier, purchasing, detailed receiving, lots/expiry, recipes, preparation and variance work. Accounting & Workforce adds expenses, workforce, payroll, tips, supplier bills, ledger, bank reconciliation and financial reporting. Accounting & Workforce requires Stock & Purchasing Pro: select them together, priced at P6,000/year combined (P2,500 for Stock & Purchasing Pro plus P3,500 for Accounting & Workforce). Growth & Multi-outlet adds customers, loyalty, vouchers, promotions, multiple outlets and advanced reporting. Growth & Multi-outlet is P2,000/year and does not require either other add-on.

Daily workflows include Manage > Bar expenses > Record expense, Manage > Supplier bills, Manage > Accounting, General ledger, Bank reconciliation, Financial statements, Payroll, Workforce, Customers & loyalty, Vouchers, Multi-outlet control and Growth analytics. Package access, staff permission, outlet scope and the visible task screen are separate requirements.

## Part H — Offline, maintenance and support

Only the offline path shown by the app is available for counter sales. Open tabs work offline too: open a tab, add rounds with Hold, and settle — all queue on the device and send in order (tab first, then the sale) when the connection returns, with weeks-old work attributed to the open shift at send time and original dates kept. With two tills on one network, tabs, shifts, menu changes, pack sizes, new products, modifiers, promotions, deliveries, counts, drawer openings and opening/closing checklists also travel directly between the tills over the local mesh, so the second till keeps selling through a long outage; each till also shows who is in shift, drawer cash movements and counts, and submitted cash-ups from the other till. Sign each staff member in on each till before going offline, because sign-ins, PINs, cash drops, counts and cash-up reviews never travel between tills — only their visible results do — and everything reconciles when the connection returns. Uncertified tab totals show as estimates; two terminals changing one tab sends the conflict to manager review instead of guessing. Bar expenses, opening/closing checklists, and void requests queue offline the same way (void approval itself always happens on the server at send time, never on the device).

Selling never pauses for a stock check: if the server check fails, the Till sells on this till's last known stock (saying so on screen) instead of blocking every product, and the server still refuses any genuine over-sale at Pay. Shift close and the shared drawer are offline-first: clock in and out, cash-up submits, drawer opening, drops, paid-outs, handovers, blind close submits and both cash-up reviews queue on the device with the operator or manager PIN already proven, and send in the same order with the same safety when the connection returns (a sale waits behind its shift's cash-up; a clock-out waits behind a provisional cash-up). Reviews done offline are provisional — the screen says they are saved on this device — until the server confirms them against its totals; an approval becomes final at sync. Selling needs an open drawer period on a shared outlet even offline: open the drawer first (opening queues too), or the Till refuses with the reason. If a drawer action answers with a timeout instead of a result, it may already be recorded: refresh the drawer list first and only retry a missing move — the retry replays the original instead of recording twice. Changing how an outlet counts cash (drawer vs pouches) always needs a connection. Device Excel/PDF exports stamp every page UNCONFIRMED and never replace the certified reports. Open-tab changes, setup, complete reports, final cash-up and Accounting tasks require a connection. A product saved offline stays visible in Products as Pending sync until the server confirms it, and the Till already sells it offline at its entered price (marked Pending sync on its card); once the connection returns, new taps wait for the sync while queued sales send in order — product first, then the sale — so nothing is lost or double-charged. A completed offline sale never asks for retry afterwards — only a genuinely interrupted Pay shows the Earlier-sale banner, which collapses to one line and always retries the original attempt, never a new sale. Clocking out requires a submitted cash-up first. Physical Count and Count All queue offline from last-known expected quantities (each line carries its baseline version; the server still rejects a stale baseline to manager review instead of guessing); Receive and Waste queue offline the same way. Certified stock labels still need a reconnect and refresh. Changing the operating profile offline saves on this computer only and warns — save again when back online. If Sell shows **Stock status unavailable — selling is paused**, restore the connection in Manage > System Health and choose **Refresh** in the Sell warning. If Sell shows an earlier verified time instead, it is selling on last verified stock data: refresh when online. The Till checks the server again; wait for product status to return before adding or charging an item. If the warning remains, keep sales paused and give the manager the time and outlet. Pending local work, cloud records, exports and recoverable backups are different things. Reconnect, wait for a final status, check the original record and never create a second payment because a first attempt timed out.

Use Manage > System Health > Backups & recovery for local encrypted backups and recovery. Use Manage > System Health for connectivity, pending work and failed operations (for an ordinary replay failure, Retry reuses the original operation ID and payload; Clear stops retries and records manager review), the Devices & displays tab for printer, drawer, scanner, screen and manual card-terminal setup. Choose Find devices to list local printers and displays, then review the choices and save, the Other tills panel to confirm the second till is linked, the Daily checks tab for the Open the bar and Close the bar routines with the card-totals compare, and Manage > Audit trail for traceable events. If a signed nearby till sends different contents for an operation ID or financial key already stored here, the incoming peer copy is quarantined and a persistent Network note appears under System Health > Sync & queue > Other tills on this network. The original local operation remains pending and this identity-conflict path creates no Failed operations row or quarantine Retry/Clear control; normal replay is not automatically paused. Do not repeat the action, change its key or clear pending work. Read the Network note with the manager. For support, use System Health > App issues > Send problem to support to send the device status summary, and provide outlet, time and a safe operation reference if requested. A lost customer slip is reprinted with the big Reprint last receipt button on an empty Sell basket. If the power went off, the Till offers the unfinished sale back instead of losing it. A manager locked out of Manage chooses Forgot PIN? Get help on the PIN prompt to send a support request (never type the PIN into the request) and uses Check for reply on the same prompt to read support's answer. Support needs only version, time, outlet, operator role, sanitized error, safe reference and the supported diagnostic bundle. Never send PINs, passwords, card numbers, payroll details or private customer information.

## Printable cards

Opening: confirm business/outlet, connectivity, equipment, float, operator, open tabs, pending work and stock.

Closing: stop or hand over sales, review tabs and uncertain payments, compare expected and counted cash, enter variance reason, submit cash-up and leave a handover note.

Emergency: preserve the original attempt, do not pay twice, open status/recovery, use Check status or Retry original when shown, confirm the record and escalate with a safe reference.
## H. Recovery and support — warning from another till

If the persistent Network note says a signed-peer identity conflict is quarantined, the incoming peer copy was rejected and the original local operation remains pending under Waiting for confirmation. That path does not automatically pause normal sync or replay, create a Failed operations row, or provide quarantine Retry/Clear controls. Keep the original visible; do not repeat the sale or stock action, change its operation key or clear pending work. Read the note at Manage > System Health > Sync & queue > Other tills on this network. For an ordinary replay failure only, the real operation appears separately under Failed operations; the manager checks its original result before Retry (same operation ID and payload) or Clear (stops retries and records manager review). If the result is unclear, use App issues > Send problem to support to send the device status summary. Include the outlet, time and safe reference only if requested; never include a PIN, password, card number or private customer information.


## Candidate quick-start manuscript — candidate v3

Candidate revision: **bar-quick-start-2026.10.06-candidate.3**  
Review date: **06 October 2026**  
Length: **5 pages**

### Page 2 — missing receipt

Do not collect payment again because paper did not print. Check the original in My sales (cashier's own history) or Manage > Sales (authorized manager/finance access). Choose Print receipt on the saved record to open the shared POS Receipt overlay. If paper still does not print, check the selected printer and paper, then print the same saved receipt again. Component checks prove the app invoked its print bridge; they do not prove the physical printer accepted paper.

### Page 4 — urgent recovery

For historical receipts, use the cashier or authorized manager path above and retry printing the same saved receipt. Never create another payment because a print is missing. For a multi-till identity conflict, see page 5.

### Page 5 — two tills disagree

A signed peer's conflicting incoming operation is quarantined. The original remains under Waiting for confirmation; normal sync/replay is not automatically paused. This path creates no Failed operations row and has no quarantine Retry/Clear controls. Keep the original visible. Do not repeat the transaction or stock action, change its operation key or clear pending work. A normal replay failure is different: its real item appears under Failed operations; manager Retry reuses its original identifiers and payload, while Clear stops retries and records manager review. For the identity conflict, read the persistent Network note in Manage > System Health > Sync & queue > Other tills on this network. If support is needed, use App issues > Send problem to support to send the device status summary; provide only safe outlet/time/reference details if requested.


## New cloud Bar: first products and access

A newly registered cloud Bar can have an empty product catalogue. The Till shows **Add your first product** after a successful empty catalogue read. An authorized manager chooses **Add products**, creates the drinks or other products, and records opening stock for stock-tracked products before selling. Search results with no matches are separate from an empty catalogue.

**Products could not load** means the catalogue read failed; it does not prove there are no products. Retry loading products. If access is denied, sign out and sign in to the intended business again; contact support if it continues. A failure in another POS service can pause selling even when products loaded. Do not repeat a sale or payment to resolve a loading error.

Manage requires your personal manager PIN, which is separate from your sign-in password. If no PIN was created, choose **No PIN yet? Set up My Staff PIN**, create your own PIN while signed in, then return to unlock Manage. An existing PIN still requires its current value; forgotten PINs use the existing reset/support path.

Money safety rule: **Preserve the original attempt. Check its status in your own My sales history or, with the right access, Manage > Sales. Print the same saved receipt if needed. Use Retry original only when the original-attempt banner explicitly offers it. Confirm the result before starting another transaction. Never change an operation key, repeat an uncertain payment, or clear pending work.**

## Find what you need

- Owner: setup acceptance, cash-up, reports, packages, backup and support.
- Manager: staff, permissions, approvals, corrections, stock, cash-up and close blockers.
- Cashier or bartender: shift opening, Till unlock, selling, payment, tabs, receipts and handover.
- Stock controller: products, deliveries, counts, breakage, availability and movement history.
- Finance user: cash-up review, expenses, supplier bills, ledger, reconciliation, payroll and statements.

## Part A — Welcome

The Bar workspace rail exposes Sell, Open tabs and Products. Stock counts, Cash & close and the Sales report live under Manage: choose Manage at the bottom of the sidebar and enter your manager PIN (managers and admins only; unlocked for 15 minutes on that device; works offline after the team list has synced once on that computer). Search results that open a Manage page ask for the same manager PIN. Essential terms are Till, outlet, shift, basket, tab, tender, pending and unavailable. The first-sale path is: confirm setup, open the shift, unlock the Till when asked, build the basket, choose the tender, confirm the completed sale and keep its receipt reference.

## Part B — Install and configure

For a cloud Bar, use a verified Tsa Bonno installer and a supported Windows computer. Sign in with the business account supplied to the customer, choose the approved business and outlet, confirm Bar mode, review currency/date/receipt details in Manage > Settings, create products and packs, set opening stock, create staff in Manage > Staff accounts, and open Manage > System Health > Devices & displays to work the numbered setup steps in order: receipt printer (pick a detected Windows printer, find network printers, or enter the direct-print target), cash drawer (tick Manual drawer for a drawer with no printer — it opens with the key), barcode scanner (one real scan), pinned screens, and card machine (Manual works with any bank machine; bridge mode needs the bank's till-integration address) — then Save and use Test all devices. Pin the customer display to the guest-facing monitor so it reopens there after restart, and optionally tick Open customer display on startup.

The setup acceptance check is complete when a demonstration operator can open a shift, make a demonstration sale, find it in Manage > Sales report, print a readable receipt, find an open tab and explain the closing path.

## Part C — Run a shift

Open the shift by typing the Opening cash float explicitly — type 0.00 when starting with no cash — and choose Start my shift. An empty float never starts a shift. If the Till asks, choose Unlock Till, select the operator in Who is taking this order?, enter Staff PIN and choose Unlock Till. With a keyboard, use Tab or Shift+Tab to move within the dialog, select your name, type your private PIN and choose Unlock Till. Backspace removes the last digit. Escape closes the dialog when it is not checking the PIN. A wrong Staff PIN says to ask an admin to reset it in Staff Management. Each operator sets their own PIN in My Shift > My Staff PIN while signed in (profile menu > My Staff PIN; admins keep the Staff Management override); if the current PIN is forgotten, ask an admin to reset it. On Sell, build and correct the unpaid basket before payment. My Shift shows a handover for the open shift: completed sales count, open tabs, waste since the shift started, and cash-up state — counts and names only, never takings.

On a shared terminal, choose Unlock Till, select your name and enter your private Staff PIN. The PIN establishes your signed-in operator. A failed PIN or locking the Till keeps it locked until a valid operator PIN or fresh sign-in succeeds. Open My Shift and, when attendance is required, enter your own PIN and choose Clock in for attendance. If your name is missing, close and reopen Unlock Till after a manager checks the staff account. Use Staff shift close for shared-drawer opening and handover. The first person on shift is taken straight to the Shared drawer tab. A shared drawer opens once per outlet per day: count the starting float, enter who counted it, and open. Sellers then clock in and out freely with no personal cash-up — all cash goes in the one drawer. Record drops to the safe and paid-outs (paid-outs need a reason) as they happen, each proven by the operator's own Staff PIN entered on the drawer card itself, and record a handover count whenever sellers change hands (handovers move no money). The Till shows Drawer not open and refuses sales while no drawer period is open. People who never touched the Till clock out without a cash-up from the Shift tab.

Pin fast sellers with the star on a product card; pinned items gather under the ★ Favourites filter and measured best sellers gather under Top sellers. Change a basket line with −, +, or by typing the quantity directly. A removed line can be restored with Undo. Clearing the whole basket asks for confirmation first. Touching the basket again after a failed payment clears the old error so the next Pay is judged fresh. An empty basket offers Same again to repeat the last sale (unavailable lines are skipped and named) and, where pool tables exist, Pool night to add every table at once before typing each box cash. Finished products grey out by themselves with Finished — out of stock and refuse extra taps (Only 2 Heineken left); the Till re-checks counts quietly after every sale, and the server still refuses any over-sale at Pay. Low badges such as Only 2 bottles left appear on cards running low; they are guidance only and never block a sale.

For Cash, enter the cash received before Pay works — tap Exact, P20, P50, P100 or P200, or type the amount received. Pay stays blocked while the box is empty so every cash receipt carries received and change. The Till shows the change due, prints it on the receipt, and leaves it big on the guest screen so the customer sees it without crowding the till; the receipt also says to close the cash drawer. The sale itself always records exactly the amount due, and the extra is change, never extra revenue. Card and Mobile money are collected through the approved external provider. Manual card mode works with any machine: charge the card on the machine as usual, then enter the machine approval code at the Till (optional). Where the supplier has fitted a bridge, a manager can enter the provider and bridge address in System Health > Devices & displays and the Till offers Send to card machine, which fills the approval code automatically — the sale itself is still confirmed with Pay and never charges twice. Once a total has been sent to the card machine, the payment choice is locked until that attempt completes or a manager reconciles it: never switch to manual entry after the machine has approved, and never send the total again while an attempt is unresolved — check the machine for that amount and use the manager reconciliation shown on screen instead. A missing printed receipt is not a reason to collect payment again. If the completed-sale POS Receipt overlay is open, choose Print receipt. For an older saved sale, use Sell > My sales as a cashier or authorized Manage > Sales as a manager/finance user; follow the saved-record procedure on page 19 or page 42. Verify the saved receipt number and total in the overlay before printing. If paper does not print, check the selected printer and paper, then print that same record again. Ask a manager or support only if the record is missing, Print receipt is unavailable, or printing keeps failing. Reprint last receipt in an empty Sell basket also prints the last receipt on this terminal.

## Part D — Tabs and corrections

Create and name a tab from Sell, reopen it through Open tabs > Resume tab → to keep selling, or choose Settle to reopen it with payment already open. With two tills on one network, stock counts include the other till's unsent sales (the Till says so and plays it safe until they send), and a tab being settled on the other till shows Settling on the other till — wait a moment instead of paying twice. The Till's Open tabs count always matches the Open tabs page (same server read, refreshed while you sell). Resume and Settle are different actions: resuming never charges. Confirm the owner and outlet; a resumed tab shows Ready to continue, or Tab changed — refresh required when it must be reopened from Open tabs. Settlement always uses the tab's own server-confirmed total for its saved lines: if the amount due shown does not match Open tabs, or the tab changed on another till, refresh the tab and rebuild the payment before charging — never pay a remembered total. Split uses Split, Number of checks and Split checks. Transfer uses Transfer waiter, Active waiter for this outlet, Choose waiter and Transfer waiter. Final settlement uses Record payment & close tab.

If a split is uncertain, use Open tabs > Unresolved operations > Check status, then use Retry original only when that split record says it is safe. If a transfer is uncertain, check its transfer record in the same view. Settlement uncertainty is separate: check Manage > Sales report or My sales for the original settlement and use Retry original in Sell only when the original-attempt banner shows it. Do not repeat an action from memory.

An unpaid basket edit, a recorded-sale correction/void, a stock return and a money refund are different events with different records and approvals. The operator requests a correction from My shift > Request sale correction, completes Reason and detail, and asks an authorised approver to enter the Authorised approver PIN and choose Ask approver to confirm. The request does not itself return money. Approved item returns restock the returned quantity and refund the original tenders; a void reverses the whole remaining sale. In the General Ledger, only manually entered journals can be reversed there, and only with a different approver's PIN — sale and purchase journals are corrected through their sale or bill workflow instead, so the money, the stock and the books always stay together.

## Part E — Products and stock

Add a product and its stock in one flow from Products > Add product or Manage > Stock counts > Add stock item: name, shared category, selling price and optional barcode first then the counted stock behind it (create matching stock, or link existing stock), the counted unit, outlet, opening quantity and low-stock threshold, then optional 6/12/24 packs with their own barcodes. A new product sells at the Till only after its catalog publication completes: Products keeps pending saves with Retry this save, and a Till sale blocked by a stale menu says to refresh explicitly — nothing is charged for the blocked attempt. The review line states the depletion plainly, for example one sale removes one bottle and a 6-pack removes six bottles. Saving twice or after an interruption never duplicates the product: an interrupted save can be retried from Products, where waiting saves show Retry this save. A product or stock name can only be used once: if a save is refused because the name already exists, use the existing product instead of saving a second one. Deleting a product removes it from the Till; a product with sale history is archived instead so reports stay intact. When nothing else sells or uses its stock, the stock item is delisted from Stock automatically while its movement history is preserved for audit, and the freed name can be used again. Stock linked only to archived products is hidden in Stock by default to reduce clutter — tick Show archived to audit, count or receive it; its history stays available. Editing reuses the same flow but never replays opening stock; use Receive or Count for quantity changes. Items counted but not sold directly use the Stock only choice. Recipe-linked items show their stock setup as read-only and keep their ingredients management in Stock & Purchasing Pro.

Use Manage > Stock counts > Receive delivery for stock that physically arrived, or choose Receive on a product card to jump straight to receiving its linked stock. Products names finished items itself: counted products at zero carry Out of stock, low ones carry Only X left with the on-hand count on their stock line, and the header counts them. Use Count for one item or Count All for a full list. Type 0 when the physical quantity is zero; an empty field is not zero. Record breakage or wastage as the supported stock event. Mark a product unavailable only when it should not be sold. Use the Waste action on a stock row for burnt or spoilt food, breakage, spillage or expired items: enter the wasted quantity with a reason and note, and the removal is recorded as one auditable movement.

Simple food can consume weighed ingredients without the recipes package: count Potatoes in kilograms with an opening quantity such as 10, then set the Fries product to consume 0.3 stock units per sale so each sale removes 0.3 kg. Sizes and extras (Small/Large, fillings) are modifier groups: the product wizard shows which groups cover the chosen category, and Till offers them at sale time instead of needing duplicate products. A 6-pack works for portions as well as bottles: a 6-pack of fatcakes removes 6 portions. Pack sizes stay 6, 12 and 24.

Food cooked in-house by the tray, such as hundreds of fatcakes a day, can skip stock entirely: choose No stock tracking when adding the product. Sales record revenue only and deplete nothing, so mark the product unavailable yourself when the tray runs out. This choice is not available for recipe-forced sections.

Each pool table is one product in the Pool category: name it Pool Table 1, Pool Table 2, choose Pool, keep price P1 and choose No stock tracking with no packs. Price must stay P1 so the quantity typed at the Till equals pula collected. Add one product per physical table; when a table is broken mark that table product unavailable. A table created earlier with stock attached keeps selling at the Till, but delete it in Products and re-add it as Pool with No stock tracking when convenient so its old stock does not linger.

Worked example: 48 opening bottles + 24 received − 19 sold − 2 broken = 51 expected. A physical count of 50 gives a variance of −1 bottle.

## Part F — Cash-up and reports

Cash & close is part of the base Bar workflow; the Accounting add-on is not required for Bar cash-up. The operator opens My Cash-up, enters Physical cash counted (P), and chooses Submit cash-up for review. A manager opens Manage with the manager PIN, then Cash & close, chooses Refresh, reviews Expected cash, Counted cash, Variance and Cash-up evidence, then chooses Return for correction or enters the Manager PIN and chooses Approve & close shift. Unavailable evidence is not zero activity.

One shared drawer closes once per outlet per day: Cash & close > Drawer close, count the drawer blind (no expected total is ever shown, not even to managers) and submit. A manager reviews it against the server total on the same page and approves or returns it with a correction note; approval closes the period and quiets empty Till shifts. Cash & close also holds the outlet cash question: How this outlet counts cash switches between One shared drawer and Separate pouches (admin only, and only with zero open Till shifts, drawer periods and reviews).

Manage > Sales report supports From and To dates, receipt/tab/operator/tender search, completed and exception review, historical receipt printing from a row or Receipt & audit trail detail, and supported exports. Cashiers can print their own historical sales from My sales. The shared POS Receipt overlay prints the saved receipt and does not record a sale, payment, void or inventory movement. My sales always shows your saved figures; until the server confirms them they carry a * estimate mark (last saved on this device, not confirmed totals), and corrections still need confirmed figures. The Sales report also carries a Waste card: quantities wasted per item with the top reason for the selected period, taken from the Waste actions only. The local Bar Slow movers card reviews stocked items with no direct product sale or return recorded in the selected window. Choose 14, 30, 45 or 90 days and use Refresh review to reload. The default is 45 days. A missing sale date means the history age is unknown. Recipe use, stockouts, and opening history are unverified, and on-hand quantities may include held or expired stock. Review the physical stock before acting. The card does not place orders or change stock. A Pool tables card shows each table separately with its collected cash for the period plus an All pool tables total: at night add each table product to one counter sale, type the cash from each table box as its quantity (Table 1 P80 = quantity 80), then Pay cash once. Pool tables pay Cash only: card, mobile money, split and account charge are disabled for a sale holding Pool lines, and the basket keeps one compact row per item with a small quantity box so several items fit without scrolling. Costed waste stays in Stock & Purchasing Pro. The Excel export adds Waste Summary and Waste Detail sheets and the PDF adds a waste section with the same quantities; the JSON companion carries the same waste dataset. Cashier cash-up and Accounting close are separate records.

## Part G — Optional packages

Stock & Purchasing Pro adds supplier, purchasing, detailed receiving, lots/expiry, recipes, preparation and variance work. Accounting & Workforce adds expenses, workforce, payroll, tips, supplier bills, ledger, bank reconciliation and financial reporting. Growth & Multi-outlet adds customers, loyalty, vouchers, promotions, multiple outlets and advanced reporting.

Daily workflows include Manage > Bar expenses > Record expense, Manage > Supplier bills, Manage > Accounting, General ledger, Bank reconciliation, Financial statements, Payroll, Workforce, Customers & loyalty, Vouchers, Multi-outlet control and Growth analytics. Package access, staff permission, outlet scope and the visible task screen are separate requirements. In Local Bar mode the Accounting screens (general ledger, supplier bills, bank reconciliation, tax working papers, budgets and statements) work against this Bar's own database and make no cloud accounting request; a screen whose local prerequisites are incomplete says so plainly instead of showing hosted data.

## Part H — Offline, maintenance and support

Only the offline path shown by the app is available for counter sales. Open tabs work offline too: open a tab, add rounds with Hold, and settle — all queue on the device and send in order (tab first, then the sale) when the connection returns, with weeks-old work attributed to the open shift at send time and original dates kept. With two tills on one network, tabs, shifts, menu changes, pack sizes, new products, modifiers, promotions, deliveries, counts, drawer openings and opening/closing checklists also travel directly between the tills over the local mesh, so the second till keeps selling through a long outage; each till also shows who is in shift, drawer cash movements and counts, and submitted cash-ups from the other till. Sign each staff member in on each till before going offline, because sign-ins, PINs, cash drops, counts and cash-up reviews never travel between tills — only their visible results do — and everything reconciles when the connection returns. Uncertified tab totals show as estimates; two terminals changing one tab sends the conflict to manager review instead of guessing. Bar expenses, opening/closing checklists, and void requests queue offline the same way (void approval itself always happens on the server at send time, never on the device).

Selling never pauses for a stock check: if the server check fails, the Till sells on this till's last known stock (saying so on screen) instead of blocking every product, and the server still refuses any genuine over-sale at Pay. Shift close and the shared drawer are offline-first: clock in and out, cash-up submits, drawer opening, drops, paid-outs, handovers, blind close submits and both cash-up reviews queue on the device with the operator or manager PIN already proven, and send in the same order with the same safety when the connection returns (a sale waits behind its shift's cash-up; a clock-out waits behind a provisional cash-up). Reviews done offline are provisional — the screen says they are saved on this device — until the server confirms them against its totals; an approval becomes final at sync. Selling needs an open drawer period on a shared outlet even offline: open the drawer first (opening queues too), or the Till refuses with the reason. If a drawer action answers with a timeout instead of a result, it may already be recorded: refresh the drawer list first and only retry a missing move — the retry replays the original instead of recording twice. Changing how an outlet counts cash (drawer vs pouches) always needs a connection. Device Excel/PDF exports stamp every page UNCONFIRMED and never replace the certified reports. Open-tab changes, setup, complete reports, final cash-up and Accounting tasks require a connection. A product saved offline stays visible in Products as Pending sync until the server confirms it, and the Till already sells it offline at its entered price (marked Pending sync on its card); once the connection returns, new taps wait for the sync while queued sales send in order — product first, then the sale — so nothing is lost or double-charged. A completed offline sale never asks for retry afterwards — only a genuinely interrupted Pay shows the Earlier-sale banner, which collapses to one line and always retries the original attempt, never a new sale. Clocking out requires a submitted cash-up first. Physical Count and Count All queue offline from last-known expected quantities (each line carries its baseline version; the server still rejects a stale baseline to manager review instead of guessing); Receive and Waste queue offline the same way. Certified stock labels still need a reconnect and refresh. Changing the operating profile offline saves on this computer only and warns — save again when back online. If Sell shows **Stock status unavailable — selling is paused**, restore the connection in Manage > System Health and choose **Refresh** in the Sell warning. If Sell shows an earlier verified time instead, it is selling on last verified stock data: refresh when online. The Till checks the server again; wait for product status to return before adding or charging an item. If the warning remains, keep sales paused and give the manager the time and outlet. Pending local work, cloud records, exports and recoverable backups are different things. Reconnect, wait for a final status, check the original record and never create a second payment because a first attempt timed out.

Use Manage > System Health > Backups & recovery for local encrypted backups and recovery. Use Manage > System Health for connectivity, pending work and failed operations (for an ordinary replay failure, Retry reuses the original operation ID and payload; Clear stops retries and records manager review), the Devices & displays tab for printer, drawer, scanner, screen and manual card-terminal setup. Choose Find devices to list local printers and displays, then review the choices and save, the Other tills panel to confirm the second till is linked, the Daily checks tab for the Open the bar and Close the bar routines with the card-totals compare, and Manage > Audit trail for traceable events. If a signed nearby till sends different contents for an operation ID or financial key already stored here, the incoming peer copy is quarantined and a persistent Network note appears under System Health > Sync & queue > Other tills on this network. The original local operation remains pending and this identity-conflict path creates no Failed operations row or quarantine Retry/Clear control; normal replay is not automatically paused. Do not repeat the action, change its key or clear pending work. Read the Network note with the manager. For support, use System Health > App issues > Send problem to support to send the device status summary, and provide outlet, time and a safe operation reference if requested. A lost customer slip is reprinted with the big Reprint last receipt button on an empty Sell basket. If the power went off, the Till offers the unfinished sale back instead of losing it. A manager locked out of Manage chooses Forgot PIN? Get help on the PIN prompt to send a support request (never type the PIN into the request) and uses Check for reply on the same prompt to read support's answer. Support needs only version, time, outlet, operator role, sanitized error, safe reference and the supported diagnostic bundle. Never send PINs, passwords, card numbers, payroll details or private customer information.

## Printable cards

Opening: confirm business/outlet, connectivity, equipment, float, operator, open tabs, pending work and stock.

Closing: stop or hand over sales, review tabs and uncertain payments, compare expected and counted cash, enter variance reason, submit cash-up and leave a handover note.

Emergency: preserve the original attempt, do not pay twice, open status/recovery, use Check status or Retry original when shown, confirm the record and escalate with a safe reference.
## H. Recovery and support — warning from another till

If the persistent Network note says a signed-peer identity conflict is quarantined, the incoming peer copy was rejected and the original local operation remains pending under Waiting for confirmation. That path does not automatically pause normal sync or replay, create a Failed operations row, or provide quarantine Retry/Clear controls. Keep the original visible; do not repeat the sale or stock action, change its operation key or clear pending work. Read the note at Manage > System Health > Sync & queue > Other tills on this network. For an ordinary replay failure only, the real operation appears separately under Failed operations; the manager checks its original result before Retry (same operation ID and payload) or Clear (stops retries and records manager review). If the result is unclear, use App issues > Send problem to support to send the device status summary. Include the outlet, time and safe reference only if requested; never include a PIN, password, card number or private customer information.


## Candidate quick-start manuscript — candidate v3

Candidate revision: **bar-quick-start-2026.10.06-candidate.3**  
Review date: **06 October 2026**  
Length: **5 pages**

### Page 2 — missing receipt

Do not collect payment again because paper did not print. Check the original in My sales (cashier's own history) or Manage > Sales (authorized manager/finance access). Choose Print receipt on the saved record to open the shared POS Receipt overlay. If paper still does not print, check the selected printer and paper, then print the same saved receipt again. Component checks prove the app invoked its print bridge; they do not prove the physical printer accepted paper.

### Page 4 — urgent recovery

For historical receipts, use the cashier or authorized manager path above and retry printing the same saved receipt. Never create another payment because a print is missing. For a multi-till identity conflict, see page 5.

### Page 5 — two tills disagree

A signed peer's conflicting incoming operation is quarantined. The original remains under Waiting for confirmation; normal sync/replay is not automatically paused. This path creates no Failed operations row and has no quarantine Retry/Clear controls. Keep the original visible. Do not repeat the transaction or stock action, change its operation key or clear pending work. A normal replay failure is different: its real item appears under Failed operations; manager Retry reuses its original identifiers and payload, while Clear stops retries and records manager review. For the identity conflict, read the persistent Network note in Manage > System Health > Sync & queue > Other tills on this network. If support is needed, use App issues > Send problem to support to send the device status summary; provide only safe outlet/time/reference details if requested.

When you switch business or sign in again while data is loading, an earlier load may be stopped. If the app says **The business or signed-in session changed while data was loading**, refresh the workspace and check the business and operator before continuing. A stopped load is not evidence of missing products or missing stock.

### Local Bar · outlet trading calendar

With Stock & Purchasing Pro enabled, the local owner can open **Manage > Outlet trading calendar**. The calendar applies to the current outlet. Review the latest scheduled revision before changing it.

Choose an effective date more than two days ahead, an IANA time zone such as Africa/Gaborone, and the service-day boundary. Enter each day’s planned hours in 24-hour time, separated by commas. Leave a day empty for planned closed. For example, 09:00-17:00, 19:00-02:00 includes hours after midnight when they fall before the next boundary. Add dated exceptions to replace the weekly hours for those dates.

Enter a reason, choose **Preview calendar**, and check the dates, hours and boundary. Choose **Save reviewed calendar** when they are correct. A revision cannot precede the latest scheduled revision. If the result is uncertain, choose **Retry saved calendar request** to keep the original operation. After a version conflict, refresh and review the latest revision.

Planned hours do not confirm that the outlet opened or that stock was available. The calendar does not place orders or establish a forecast.

## Local Bar · owner recovery guidance

In **Ready to trade**, read each gate separately. **Unknown** means the screen has not verified the gate. Choose **Refresh** and check the local service in **Manage > System Health** if the check still fails. A **Blocked** gate needs its stated action before trading. If the local database is unavailable or read-only, stop trading and ask the owner to review service health. When the service reports **Accounting chart complete** as blocked, ask an authorised finance operator to review the **Chart of accounts**, then return and refresh readiness. Basic Bar does not require an accounting chart unless the local service reports it as a blocker.

After signing in locally as the owner, open **Ready to trade** and find **Set up your licence and purchased add-ons**. Connect the licence account only after reviewing what is sent and giving consent. Verify the account email when prompted. Licence connection does not enable reporting or cloud backup. You can continue offline or import a signed licence file in Settings > Subscription & Access. Review the last verified installation, last attempt and next eligible scheduled check when shown. If the account is linked and the refresh fails, retry the licence refresh from the saved task. Keep trading within the access already installed.

If first-owner setup was interrupted, resume the saved owner setup with the same PIN and password. A different PIN is refused. If the original credentials are unavailable, preserve the saved setup and contact authorised support. Do not create a second Bar.

In Manage > System Health > Local Recovery, review Your protection at a glance. The main button opens the next safe step. Expand Protection controls and advanced details for backup, copy and account controls. If a copy cannot be checked, reconnect the registered drive and choose Check copy status. The last test applies to the base named in its evidence. Test the latest base in isolation when prompted. An isolated test leaves live trading data unchanged.

For a lost main PC, use I need to recover my Bar. Preserve each till and its saved operations. Restore on the replacement PC through Welcome > Restore an existing Bar. Choose the restore time explicitly and check the device time zone shown beside the field. For a signed cloud point, choose a time at or before its last recoverable time. If the clock changes and the time is missing or occurs twice, choose an unambiguous time before continuing. Activation needs verified fencing and reconciliation. After an interruption, check the saved operation’s status before starting another. If the saved escrow key is unavailable in this app session, preserve the candidate and saved request. Contact authorised support to continue. Do not start another restore. Offline recovery help is also available at sign-in and contains no business details.

## Commissioned local Bar · saved tab additions

In Open tabs, a Saved tab addition may appear after an interrupted hold or repeat. Choose Check status / retry original to recover the saved operation. It may already have committed. If the local authority confirms refusal, choose Dismiss refused attempt and review the open tab before adding anything. If the tab changed after a repeat preview, close the preview and review the round again. Keep the original operation visible until its outcome is confirmed.

### Local Bar · Today sales briefing

Managers with sales-report access can see the previous business date’s recorded sales, returns, tax, tips and completed-sale average in Manage > Today. Recorded totals include tax and tips. When no completed sales exist, the average is unavailable. Use Review sales to open the report. The local report checked time and date labels use the business time zone shown beside them. If the time seems wrong, ask the owner to check the configured business time zone and refresh Today. If the briefing is unavailable, retry or review the report; selling can continue.

Managers who also have cash-up access can see the previous day’s reviewed cash difference when every count has an independent review. An unavailable difference can mean a count is missing, pending review or the evidence changed. Open the cash-up report to review the records.

### Local Bar · Purchase Suggestions

In Plan replenishment, review recorded net sale depletion and the number of days with sale depletion when that evidence is available. Restocked returns reduce the net figure. Days with sales do not establish all open days or stockouts, so a forecast remains unavailable until those records can be verified. Enter a reviewed target and pack size to prepare an eligible reorder.

Open Purchase Suggestions from the stock workspace when the purchasing package and your access allow it. Review usable stock, excluded lots and dated inbound before entering a target and confirmed pack size in Plan replenishment. A planned quantity is available only for an eligible reorder line. Changing the target or pack clears that planned selection. Open the planned quantity for a read-only review. This review does not save a draft or create an order. Refresh and review again if stock changes. Undated or overdue orders and incomplete lot records need review before planning. A forecast is unavailable until trading-day and stockout history can be verified. Creating an approved purchase order requires a different manager’s PIN. If the result is uncertain, retry the saved operation before creating another order.

Open Observed supplier lead times to review recorded days from order to final
receipt for fully received orders. Expand a supplier to see the source orders
and dates. A median needs at least three verified orders. The observation does
not change the promised delivery date or the quantity ordered.

For an item without a preferred supplier, choose an active supplier in Purchase
Suggestions. Review the item and supplier, enter the supplier’s confirmed unit
cost, then choose Save preferred supplier. This saves the preference and cost
without creating an order. If the result is uncertain, choose Retry saved
operation before changing another preference or creating an order. Refresh if
the item or supplier changed.

In Stock, choose Review stock expiry exposure to see recorded remaining lots
that are expired or expire within 30 days. Quarantined lots are labelled.
Items with unverified balances are excluded, and lots without an expiry date
are counted separately. Check the physical stock before taking action. Refresh
the evidence after stock changes. This review does not write off stock.

### Local Bar · Till suggestions and briefing comparisons

An authorized manager can switch Sales suggestions on this till on or off. When verified sales history is available, the Till may show Popular in this period or Often sold together. The suggestions stay with the first item in the basket until the basket is empty. Items already selected or no longer eligible are hidden. Tap an item to add it through the usual basket checks. For a sold-out item, Find alternatives opens available items with similar type, unit and price. Review the item before choosing Add. Suggestions do not change prices or reserve stock. They do not establish dietary or allergen suitability.

While a basket is still being edited, choose Undo last edit to reverse a recent addition, quantity change or removal. You can repeat this for recent edits. If the item, price, options or stock changed, review the current menu and add the item again. Undo clears when payment starts, a check is held or submitted, or the operator or outlet changes.

Manage > Today may also show a same-weekday sales comparison when four earlier complete, comparable trading days are verified. Expand the comparison to review the baseline and source dates. The comparison may be absent after a correction, a setup change or when trading history is incomplete. Review sales opens the briefing date in Sales report. Refresh to check updated figures.

With accounting access, expand Posted POS gross profit to review revenue excluding tax and tips, posted cost of goods sold and the change against the four matching weekdays. Open a journal to review its source. Profit is unavailable when revenue and cost postings cannot be fully reconciled. The comparison does not identify price or product mix contributions.

With Accounting and report access, expand Posted expenses to compare posted expense documents against the mean of four comparable weekdays. An inactive account can still appear when it has posted history. A percentage is unavailable when the four-day baseline is zero. Open a listed journal to review its source. Payroll, cost of goods sold and manual journals are excluded. Refresh Today if the comparison is unavailable or a correction has been made.

With accounting access, expand Posted expense documents to review the largest changes for active expense accounts. The amount is compared with the median of the four matching weekdays. The percentage uses that positive median as its baseline. Open a source journal to check the posting. Payroll, cost of goods sold and manual journals are excluded. Accounts without a positive comparable baseline are omitted.

### Local Bar · Today accounting checks

Managers with accounting access can see links to bank reconciliation, draft supplier documents, unfinished payroll and journal checks for the current month. Open the relevant workspace to review the source records. The journal link opens the indicated close month. A missing or incomplete check is shown as unavailable. Refresh Today to check again. These links do not approve, post or close anything.

### Local Bar · Owner add-on switches

In Settings > Subscription & Access, the signed-in owner can switch included Stock & Purchasing Pro and Accounting & Workforce on or off for this Bar. Accounting & Workforce requires Stock & Purchasing Pro to be on. Switching off keeps existing records and does not change the licence. Core selling remains available. If an earlier till-only choice still hides an add-on, use Save this till’s previous off choice for the Bar to make that choice apply across the Bar. If the save is unconfirmed, choose Retry saved request before changing another preference. Reconnect to the local Bar service if preferences cannot be verified.

The trial includes these add-ons. After the trial, a Basic licence without purchased extras still supports core selling. The access list shows each included add-on by name and whether it is enabled.

In **Settings > General & receipts > Receipt email delivery**, check the delivery status. The signed-in owner with settings permission can enter the SMTP host, port, username, password and sender address. Enter the password when saving. It is never displayed after saving. The optional reply-to address can be left blank. If the status is unavailable, refresh status and check the local Bar service. Receipt delivery setup is separate from the business contact email.

### Local Bar · Offline access

The local Bar and business chooser do not open public websites or email links from the app. Use the Bar Manual and Quick Start in the app for offline guidance. Cloud Sync status appears in System Health when the authorised service is configured. Local trading and recovery use the local service connection.

### Local Bar software updates

An authorised manager can open Manage > System Health > Desktop application update to check for an approved online release when connected. Download the offered update, review its version and notes, and enter the requested authorisation details before installing. The app checks the signed package and creates and verifies an encrypted backup first. Resolve outstanding local work before installing. If a download is interrupted, check again and retry. Trading can continue offline. An authorised manager can also select a signed package from local media. If the signing trust is unavailable, contact your administrator. Do not install an unverified file.

### Count evidence and price reviews

In Stock, record a physical count or Count All. Counts record the observation. A manager can open Review count variances to see the recorded and counted quantities. Enter the reason and have a different authorised manager approve the adjustment. If stock moved since the count, recount before applying. If the reply is lost, use Check saved count and keep the original operation until its outcome is confirmed.

In Review count variances, expand Repeated count differences for review when it appears. It lists the latest count evidence for five business dates and highlights repeated material differences for investigation. The dates use the configured business timezone. Check the original counts and recorded reasons before deciding what happened. This guidance does not change stock or approve an adjustment. If the source cannot be verified, refresh the reviews.

In Stock, open Daily blind count sheet to see the item names and units for the
saved daily selection. Count each physical item and record its quantity. The
sheet hides expected quantities and selection reasons. If the reply is
uncertain, retry the saved count. If stock moved, record a fresh count.

An authorised reviewer can open Daily count shortlist. The saved selection
uses recorded value, repeated differences, sale usage and daily rotation where
evidence is available. Reasons appear after a count is recorded. Review any
variance separately. Managers with settings access can change the limit for
future daily selections. Refresh to check the current status.

After a count is recorded, expand Original selection evidence to see the
saved balance, recorded cost and recent source references used for selection.
Older saved jobs may have no original evidence. The blind count sheet keeps
this information hidden.

In Stock Pro, a blind count shows the lot and saved unit or bottle conversion without the expected quantity. Record the count evidence first. Review any variance in Stock and select its disposition before separate manager approval. A changed lot or conversion requires a fresh count.

The owner can open Products and choose More to open Price review and history. In Bulk price review, select products and enter a fixed change or percentage and the tax basis. The preview shows the current business date. Review the old and new prices, available margin and pack variants. Only selected products change. A different authorised manager approves the reviewed batch. Keep the source operation ID shown after confirmation. If a reply is lost, check the saved price batch before attempting another change. Future dates require a supported scheduling workflow. To review a reversal, choose a confirmed batch under Reverse a confirmed price batch. The list shows verified recent history for this outlet. Use Find an older batch by reference only if the batch is outside the recent list. Review the current and restored prices, enter a reason and obtain a different authorised manager’s approval. If the reply is lost, check the saved reversal before making another change. A changed price or previously reversed batch cannot be reversed again.

### Local Bar · Recurring expense review

In Manage > Bar expenses, use Recurring expense drafts to create a template with a source reference, cadence, dates, accounts and an amount policy. Choose whether a receipt reference is required. Templates belong to the signed-in authorised operator. Preparing drafts never posts an expense. When this workspace opens, due dates are prepared separately, including missed dates. Monthly dates use the original day, or the last day of a shorter month. The business timezone determines the due date.

Review each draft before confirming and posting. Enter the amount when the template asks for review and provide the required receipt reference. Use Discard with a reason for a draft that should not be posted. Discarded dates do not reappear. Editing or suspending a template affects future drafts. Used last time offers an active account from the last confirmed matching expense; select it only after checking it, or choose another account. Amounts, receipts and approvals are never filled from the suggestion.

If a recurring action has an uncertain result, choose Retry saved recurring action before starting another. The original operation is checked with the local Bar service. If an account is disabled or the draft changed, refresh and review the current record. Payroll comparison likewise requires verified current and prior source records. Changed payroll source records must be reviewed before finalisation; finalisation does not pay staff. Supplier credit notes require exact reviewed lines and their authorised approval before posting.


### Review the product catalogue

In Products, use Template to start a new product with editable category, unit, price and pack layout. Enter a new name and select how it tracks stock. Barcodes, stock links and opening counts start fresh. Similar products can have different packaging. A matching barcode opens the existing product or archived record for review. Confirm restoration before saving an archived product.

The wizard shows the stock consumed by a sale and each selected pack. Recipe previews identify the verified recipe version and ingredient quantities. In Catalogue review and cleanup, review unavailable products, name and unit matches, archived stock with a balance and existing recipes. Open the relevant product or Stock to review it. No records are merged or changed by the review. Old unsold products and other outstanding records are excluded until complete evidence is available.

With purchasing access, choose Review open purchasing to see outstanding order lines for the current outlet. Check the order number and received quantity before changing or archiving stock. If the list changed or could not be verified, refresh and review it again. This check makes no changes to orders or stock.

With report access, choose Review slow-moving stock to see stocked products whose last recorded sale was more than 30 days ago. The date uses the verified business timezone, or UTC when the local timezone cannot be verified. The displayed timezone appears beside the date. Products without a verified sale date are excluded. Check the product and its history before changing the catalogue.

### Local Bar · Replace an unposted payroll snapshot

In Payroll, review the prepared snapshot. If its approved sources changed, enter the reason for replacement and have a different authorised manager approve supersession with their PIN. The original remains visible as superseded and cannot be posted or exported. Correct and independently approve the affected source records, review the complete roster, and calculate a new snapshot for the same period. Review and separately approve the new snapshot before posting. A finalised payroll cannot be superseded here. If the result is uncertain, retry the saved payroll operation before starting another.

### Local Bar · publish the owner sales briefing

In Manage > Today, an owner with settings and report access can choose Publish owner summary. Review the date and confirmation. The default summary includes recorded sales, returns, tax, tips and the average completed sale. Four comparable weekdays appear when the recorded closed-shift windows match. An owner with Accounting access can separately select Include verified expense and profit figures when the local service supports it. Unverified figures remain unavailable.

Cloud Sync must already be enabled and the owner connection approved. Publication queues a local revision. The Manager owner view shows it after successful delivery. Select the matching To date. An offline saved copy shows its last receipt time. If the local result is uncertain, return to Today in the same owner session and retry the saved publication before starting another.

For optional reporting, open **Settings > Subscription & Access** as the local Bar owner. Under **Completed-sales reporting**, enter the one-time connection code from your owner portal and choose **Request owner connection**. Approve the Bar in the owner portal, then return and choose **Enable reporting after approval**. Review status to check the last acknowledged delivery. Local trading continues while reporting is offline. Keep the connection code private. A server administrator must provision the reporting receiver before setup is available.

For optional reporting, open **Settings > Subscription & Access** as the local Bar owner. Under **Completed-sales reporting**, enter the one-time connection code from your owner portal and choose **Request owner connection**. Approve the Bar in the owner portal, then return and choose **Enable reporting after approval**. Review status to check the last acknowledged delivery. Local trading continues while reporting is offline. Keep the connection code private. A server administrator must provision the reporting receiver before setup is available.

### Local Bar · review unusually large sale movements

In Stock, select an item under Read-only movement history and choose Review movement evidence. The review compares gross sale depletion with earlier operations of the same reason and base unit, using local posting dates. Returns are excluded. A comparison needs at least 20 earlier operations across five dates within 45 days. A signal is at least three times the median and one base unit above it. Check the listed operation and movement IDs in the ledger. A signal does not establish cause and cannot change stock. If the history exceeds 1,000 movements or changes during review, use an authorized dated ledger review.

### Replenishment and posted product changes

Open Purchase suggestions under Menu & stock. Use Plan replenishment to review the current outlet's usable stock and dated inbound. Choose Apply horizon to refresh the plan. If stock changes while the plan loads, refresh before preparing a reorder. A plan does not place an order.

In Manage > Today, expand Posted POS gross profit and Reconciled product changes when available. Review the source journals for the dates shown. Weekday totals are rounded to cents. Product breakdowns allocate rounding cents to the largest remainders so the changes add up to the total. Product changes are withheld when direct-sale costs cannot be reconciled, including some returns and recipes. The comparison does not establish a price or product-mix cause.

### When the Main Server needs an upgrade

If the app reports that the Main Server is incompatible, preserve the existing Bar and contact an authorised Windows administrator. Reconcile saved work on every till and close shifts and tabs. The administrator should follow the guarded server upgrade procedure and verify the backup and service before trading resumes. If the upgrade fails, keep the checkpoint and logs and contact support.

### Sell with the keyboard or scanner

Use Tab to move between controls and Space or Enter to activate a focused button. Finish or close a confirmation before scanning another item. If a scan is interrupted, return to the product search field and scan again after checking the basket.

### Review a repeated tab round

If the latest round cannot be identified, review the lines individually. A line with ambiguous history cannot be selected. Refresh the tab before trying again, and check the current prices and quantities before confirming the repeat.

### Receive a local Bar purchase order

Enter the quantity physically received on each line. Record the supplier delivery reference, and add lot and expiry details where applicable. A partial delivery can be recorded separately. Check the remaining quantity before confirming. If the result is uncertain, review the saved receipt and retry the same operation when offered.

In the cloud-connected purchasing workflow, select the receiving stock location and confirm the order receipt. This workflow records the order quantities. Stop and contact your manager if the delivery is incomplete.

### Review local Slow movers

Open Manage > Sales report and find Slow movers. You need stock and report access. Choose 14, 30, 45 or 90 days in Review window. Use Refresh review to check the current outlet again. The snapshot lists stocked products with no recent direct sale or return on record. A missing date means the age is unknown. Recipe use, stockouts and opening history are unverified, and quantities may include held or expired stock. Check the physical stock before making a decision. If the review reports that stock changed or the evidence could not be verified, refresh and review again. This card does not change stock or place an order.

### Open and attach cash-up proof

Open Cash & close and select the submitted cash-up. Where attachment is available, choose Attach proof and select a PDF, JPG or PNG. The local Bar limit is 600 KB. The cloud limit is 8 MB. Choose View to open a saved proof. If the viewer is blocked, allow pop-ups or use the offered download and try again. Refresh the report if the proof list cannot be verified.

### Local Bar · Practice controls

In the separate Practice window, choose a practice owner PIN to create or resume the isolated workspace. Use the displayed practice owner ID and PIN to sign in. Choose Reset practice and type RESET_TRAINING to confirm a reset of Practice only. Choose Close practice window to return to live work. Keep the live Bar window open when needed.


## Local Bar · Settings, Today and Sell

### Practice Bar

An authorized manager opens Settings > Training and chooses Open Practice Bar. The separate window uses its own practice database. Create or resume the practice Bar, then use the displayed practice owner ID and your practice PIN to sign in. The amber TRAINING banner identifies the practice window. Choose Close practice window to return to live trading. To reset practice only, choose Reset practice, type RESET_TRAINING and choose Confirm reset. Cancel leaves practice unchanged.

### Trading hours

For an authorized owner with Stock & Purchasing Pro, open Settings > Trading hours. Set the effective date, time zone and service-day boundary. Toggle each day Open or Closed, enter Opens and Closes, and use Add interval or Copy to all days where needed. Add dated exceptions and a reason. Choose Preview calendar, review the dates and hours, then Save reviewed calendar. Changes must start more than two days ahead and cannot precede an already scheduled revision. If the result is uncertain, use Retry saved calendar request. These planned hours do not prove the outlet opened.

### Today and Sell

Manage > Today shows the current outlet business day, recorded sales, your Till shift, cash handling and verified staff status. Refresh to check again. Expand Previous-day briefing for the prior day when your access allows it. On Sell, use Full screen in the top bar for more space and Exit full screen to return. Under More, an authorized manager can switch Quick-add suggestions on or off. Quick add appears for an empty basket and Often sold together can appear after a product is added when verified suggestions are available. Check the basket before payment.

Cancel on the manager PIN prompt leaves Manage locked. Choose Unlock with manager PIN to try again, or navigate to a permitted workspace. Cancel does not grant access.

### Local Bar · Devices and receipt settings

An authorized settings manager opens **Manage > System Health > Devices**. Choose **Find devices** to refresh the local printer and display list. A suggested printer requires your selection. Detection does not verify printing. Choose the receipt method, printer and paper width, then save the device settings. Choose **Preview receipt** to inspect the sample layout. The preview does not print a page or verify a printer. Under displays, choose **Identify** beside a connected screen. Its temporary number helps you match the screen to the list. Choose the correct display for the customer screen and save the preference.

Use the scanner input check with a product label. Confirm the captured input only after checking the result. A keyboard can also enter text, so this check alone does not prove a physical scanner is connected. No barcode is stored by the local input check.

For on-site acceptance, connect the actual printer and check its paper and connection. Print a saved receipt using the authorized receipt action, verify its number and layout, and check a real scanner label in Sell without completing a sale. Confirm the customer display on the intended monitor. Check a connected drawer and payment terminal with your installer using their approved procedures. Record the results separately. Local previews and display identification do not verify physical printer, drawer or terminal operation.

If printing fails, preserve the recorded sale and print its same saved receipt after checking the printer. Configure receipt email under **Settings > General & receipts > Receipt email delivery** as the owner with settings permission. Enter the SMTP password again when saving. If the status is unavailable, refresh and check the local Bar service. Never share the SMTP password in a support message.
