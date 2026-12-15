# Implementation prompt for Lodge F&B

Copy the block into a chat with the Tsa Bonno HospitalityOS workspace open.

~~~text
Implement docs/engineering/lodge-fnb-ux/SERVICE_SIMPLIFICATION_PLAN.md.
Read it in full, then read AGENTS.md, PROJECT_STATE.md and docs/ARCHITECTURE.md.
Preserve unrelated edits and the current staging area. Stop at local review.

The first acceptance test is visible Menu → Add item → Save item →
New order → select the new item → pay or charge a room through the canonical
till, all at the same outlet. A Lodge with F&B access must be able to work
the basic kitchen queue with optional modules off.

1. Fix creation and sale first. Open menu editor currently loops to the
   read-only menu. Connect Add item to the existing authorized POS editor.
   Show name, price, category and outlet. Preselect a verified outlet and
   collapse optional fields. Prove a simple meal can become sellable under
   the authoritative stock-readiness rules. A tracked item links to
   existing Lodge Inventory. Refresh after confirmed catalogue publication.
   Keep table bills, room and event charges, and cash-up usable. Simplify
   the common till actions and show secondary detail where needed.

2. Make Kitchen tickets the basic Lodge queue. Use New, Preparing, Ready,
   and Served with the current contracts. Show Kitchen and Bar filters
   where configured. Remove Stations and Analytics from daily Lodge
   service, including direct daily routes. The shared workspace currently
   ignores the hub's enabledTabs hint. Fix the dead-end for a permitted
   ticket reader. Verify when the existing paid, room-charge, and open-check
   paths send tickets. Preserve safe retry, outlet access, and stale-read
   protections.

3. Preserve and prove the existing stock and report integration. Menu
   availability must reflect the selected outlet and the same shared-item
   rules as the till. Stock and Sales report already target Lodge Inventory
   and POS Sales. Carry the outlet both ways and align the stock list,
   filters, and visible counts. Prove one tracked sale creates one stock
   movement and one report entry in the correct outlet. Keep pending work
   visibly pending. Use the existing financial and inventory contracts.

4. Reduce the default Lodge surface. Keep Today clear of the optional
   catalogue. Give managers a short setup list. Keep configured room
   service, included meals, and relevant food-safety workflows reachable.
   Remove restaurant-only activation cards and daily entry points from the
   default Lodge experience. Preserve enabled workflows, records, and
   authorized history.
   Apply Lodge colours through the embedded views, till and editor. Check
   the peach and copper guides, purple counters, orange/blue outlet
   buttons, and low-contrast kitchen controls. Preserve the standalone
   Restaurant & Bar palette.

Use the plan's visible first-meal and two-outlet test cases. Cover stale
responses, unavailable reads, and ambiguous saves through the current
recovery paths. Preserve existing stable IDs, pricing, folio and stock
authority, and offline replay. Use a disposable database when validating
authoritative behavior. Keep hosted and customer data out of the test.

Run the plan's actual scripts and rendered checks. Report the exact
results, screenshots, touched files, any verified baseline failures,
remaining verification, and Bar manual impact. Leave commits, deployment
and hosted changes for separate authorization.
~~~
