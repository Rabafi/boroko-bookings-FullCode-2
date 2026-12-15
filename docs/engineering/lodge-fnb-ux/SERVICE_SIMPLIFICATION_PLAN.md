# Lodge Food & Beverage service simplification

Implementation handoff · 2 December 2026

The first acceptance test is a manager adding a meal through the visible Lodge menu, then a cashier finding it in the same outlet’s till and taking a sale or charging a guest’s room. Basic kitchen service should work for a Lodge with F&B access before any optional module is enabled. Stock movements and confirmed sales belong in the existing Lodge Inventory and Reports screens.

This pass builds on the [earlier Lodge F&B plan](TECHNICAL_PLAN.md). Preserve its outlet, authorization, financial, audit, and offline protections. The December audit used a rendered fixture and source checks. Hosted and installed behavior remain separate verification.

## 1. Make creating and selling the first item easy

### Menu and item creation

1. Rename the daily entry to **Menu** and make **Add item** the primary action for a menu manager. Staff can search the current outlet’s menu and see availability. Use the existing outlet catalogue so a first meal, drink, or product requires no additional catalogue setup.
2. Connect **Add item** to the authorized Lodge POS editor in POS.jsx. The audit reached it through the existing POS menu tab. FnbMenuAvailability.jsx currently points **Open menu editor** back to its own route, and Lodge hides the ordinary **Menu Items** POS tab. Use an explicit Lodge F&B handoff to the existing editor. Open the form only after the outlet and menu-manage permission are verified. Include **Back to menu** with the same outlet.
3. Show name, selling price, category, and outlet in the simple form. Use existing category choices and preselect a verified outlet. Require a choice when more than one outlet is eligible and none was selected. Keep barcode, custom station, prep time, dietary markers, and other optional fields in **More details**. Show stock fields when the item requires them. Keep **Save item** visible without scrolling past those fields.
4. Use the existing menu creation IPC and authoritative RPC. Check the active stock-readiness rules before building the UI. The generic adapter defaults an unlinked item to recipe stock, and the repository’s menu RPC forces a recipe for some categories. Verify with a disposable database that a legitimate simple, untracked Lodge item can be created and sold under the supported policy. Use a valid existing untracked method where allowed. If that policy would force a recipe for an intended untracked Lodge meal, identify the exact constraint and implement any necessary Lodge-specific rule on the server with verified product context. Keep tracked items linked to existing eligible stock or their required recipe. Preserve Restaurant & Bar behavior and all stock, tax, and outlet validation. Make the reason and recovery clear when a saved item is still unready to sell.
5. Refresh the authoritative catalogue after a confirmed save. Show **Ready to sell** only when the item is available at the verified outlet and give the manager a direct **New order** link there. If saving succeeds but catalogue publication fails, surface that result and guide refresh or recovery. Check the original outcome after an ambiguous save. Avoid duplicate creation on retry.
6. Make Menu reflect the outlet selected in the header. The current listing renders catalogue rows from across the operator’s eligible outlets. Use the same outlet and shared-item rules as the till and ignore late responses. Replace the silent 80-item cutoff with search or clear pagination. Distinguish an unavailable read from an empty menu. Keep item editing permission-gated. Use a narrow availability update only if its existing contract safely preserves concurrent edits. A full-record update can overwrite unrelated price, stock, or outlet changes.

### Selling and kitchen

1. **New order** opens the existing scoped Lodge till. The primary flow is **find item → add quantity → choose payment or bill destination**. Use the confirmed catalogue price. Keep common choices visible and reveal table selection, event folio, split payments, and other details when relevant. The current till shows both **Walk-in / Charge to Room / Event Folio** and **Quick / Table / Room**. Simplify the presentation while preserving each underlying workflow, including room billing independent of room delivery.
2. Keep verified outlet, active shift, booking and table context, current prices, stock validation, exact retries, and audit. An invalid or denied outlet must lead to recovery. Protect existing carts, open checks, cash counts, and pending work during scope changes. Use the current financial and stock contracts and distinguish pending or offline outcomes from confirmed sales.
3. Within Lodge F&B, **Kitchen tickets** works with optional modules off. Show one queue for a single prep area. Where kitchen and bar are configured, offer **All**, **Kitchen**, and **Bar** filters over existing routing. Use familiar **New → Preparing → Ready → Served** labels and the existing state contracts. Keep item, quantity, and destination visible. Keep date history secondary and preserve access to unfinished orders.
4. Remove **Stations** and **Analytics** from daily Lodge service. The hub passes an enabledTabs hint that the shared RestaurantWorkspace currently ignores. Enforce the simple route and subnavigation. The audit also found that a view-only operator’s **Waiting tickets** link returned to Today. Allow ticket readers with the existing view capability into the queue. Keep write permissions for transitions. Preserve configured station routing, outlet checks, failed-read feedback, and the fixes for late responses and floor cache.
5. Trace when the current pay-now, room-charge, and open-table flows send tickets. The audit verified adding to the cart. It did not establish whether saving an open tab sends a prep ticket. Use the real operation for each supported path and verify the ticket appears at the point staff need it. Identify any unsupported case that requires a separately scoped authoritative operation.

## 2. Keep stock and reports connected to Lodge

### Lodge Inventory

**Stock** already opens Lodge Inventory and passes the selected outlet. The list uses that outlet and has a return link. Inventory’s low-stock badge currently counts the entire loaded item list, and the Today low-stock link opens the general stock view. The menu listing also has the outlet mismatch described above.

- Keep Lodge Inventory as the owner of stock items, counts, movements, and history. Link a tracked product to an existing eligible stock row. Keep the catalogue item and stock record connected through the existing identifiers. Preserve existing recipe and stock links.
- Make scope agree across the menu, till, Stock link, list, low-stock filter, displayed counts, and return link. Use a direct stock action while a trustworthy scoped count is unavailable.
- In an isolated test, sell a tracked item and confirm that stock changes once at the proper location and the movement appears in the existing Inventory view. Test an eligible untracked item separately. Preserve the existing return, void, and replay contracts.

### Lodge Reports

**Sales report** already opens the Lodge POS Sales tab. The report reads the selected outlet through the existing POS sales API and has a return link to Today. These links establish navigation. End-to-end reconciliation in an installed app remains unverified.

- Use the canonical POS Sales report for confirmed sales and the canonical Expenses page for expenses. Carry the same outlet into those pages and back. Prefer direct destinations over duplicate F&B bridge screens.
- In an isolated test, confirm that the same sale appears exactly once in POS Sales for the correct outlet and business date. Pending work remains visibly pending. Confirm the existing room and event folio treatment, and verify the existing reversal and audit effects for a correction.

## 3. Reduce clutter and preserve the product distinction

| Place | What belongs there |
| --- | --- |
| **Daily Lodge F&B** | Today, Menu, New order, and Kitchen tickets. Simple tables and open bills where used. Direct Stock, Sales report, and authorized cash-up. Keep Today clear of the More tools catalogue. |
| **Configured Lodge tools** | Basic menu and table setup for managers. Room-service delivery, included meals, and relevant food-safety workflows where used. Keep existing records and enabled workflows available to their authorized staff. |
| **Restaurant & Bar** | Advanced station routing and timing, waitlists, combos, recipe costing and batch production, supplier purchasing and lots, workforce and tips, provider settlements and customer funds, and advanced outlet reporting. |

### What leaves the default Lodge experience

- Remove new activation cards and daily entry points for the restaurant tools listed above. Replace the More tools activation wall with a short setup and guest-service list. Replace duplicate screens that only send staff to Lodge Inventory, Reports, or Expenses with direct links.
- Preserve access to existing enabled workflows and their history for authorized staff. Retain orders, recipes, financial records, and audit evidence. Route any retained advanced link to a real authorized destination. **Recipes** currently leads to the read-only menu view.
- Keep basic tables and open bills, room and event billing, ordinary stock, sales reports, and cash-up. Configured room delivery, included meals, and food-safety checks stay available. Preserve current Lodge POS entitlement. Changes to paid feature eligibility require an authoritative commercial policy and a separate customer transition decision.

## 4. Finish the Lodge palette through the till

- Apply existing Lodge tokens across the F&B hub, reused views, linked Lodge till, item editor, and dialogs. Use product-scoped variants. Preserve the standalone Restaurant & Bar palette.
- Recheck the reproduced carryover. **Cash & close** has a peach guide and copper accent. **Reservations** and **Daily Close** have purple counters or tiles. The linked Lodge till has orange and blue outlet buttons. **Kitchen** has low-contrast controls against green. Use the updated Tables hero and floor map as a reference.
- Remove repeated titles, duplicate guidance, and intermediate link cards. Keep one obvious primary action on each daily screen. Check readability, focus, selection, warning, disabled, empty, and error states at 824 and 1190 px of content width, or equivalent desktop widths.

## 5. Verification and handoff

Use the actual renderer entry and router, a manager and restricted cashier or kitchen reader, two outlets, and optional modules off. Use isolated fixtures for UI checks and a disposable database when confirming or changing authoritative operations.

| Scenario | Acceptance |
| --- | --- |
| First meal | A manager opens **Menu → Add item**, saves a server-permitted meal, and sees its confirmed availability. A cashier finds it under **New order** in the same outlet. |
| Stock and sale | A tracked sale produces one stock movement and one POS report entry at the correct outlet. A legitimate untracked item creates no stock movement. Both paths preserve the selected outlet. |
| Basic kitchen | An eligible Lodge can open the board without module activation or station setup. Approved staff can progress a ticket. Kitchen and bar route correctly when configured. |
| Scope and recovery | Denied scope, unavailable reads, ambiguous save, stale results, pending edits, existing carts, and existing enabled-tool history behave safely. Standalone behavior stays compatible. |
| Visual | Capture Menu, Add item, the till cart, Kitchen, Tables, and the Inventory and Reports handoffs. Recheck F&B subpages at both widths. |

~~~powershell
node --test tests/lodge-food-beverage-integration.test.mjs tests/lodge-fnb-outlet-behavior.test.mjs tests/fnb-progressive-activation.test.mjs
npm.cmd run test:offline-pos-critical
npm.cmd run build
~~~

Use the existing Electron fixture config at Playwright tests/playwright.electron.config.cjs or an equivalent rendered harness. Run npm.cmd run typecheck:renderer-ipc for bridge changes and npm.cmd run build:hospitality-pos when shared till or restaurant components change. Reconfirm the known migration assertion and other baseline failures separately. Record exact test results, changed paths, screenshots, Bar manual impact, and installed or hosted verification still outstanding. Follow AGENTS.md for PROJECT_STATE.md. Preserve the existing staging area and stop at local review.
