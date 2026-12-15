# Implementation prompt for Lodge Food & Beverage

Copy the block below into a Codex chat attached to the Tsa Bonno HospitalityOS workspace.

```text
Implement the Lodge desktop Food & Beverage UX overhaul described in
docs/engineering/lodge-fnb-ux/TECHNICAL_PLAN.md. Read that entire file,
AGENTS.md, PROJECT_STATE.md and docs/ARCHITECTURE.md before editing. Check
git status and preserve unrelated work. The user will request review separately.
Deliver code and local verification for review without releasing it.

The operator outcome is a simple service home. Start on Today, keep one New
order action, make the chosen outlet reliable, give tables and kitchen tickets
a direct path, make menu availability easy to find, and open the existing till's
Cash-Up view directly for authorized staff. Keep Charge to Room and Event Folio
on the existing Lodge till. Put advanced and setup tools under More tools.

Work through the plan in order.

1. Reproduce the two-outlet failure in current code and record the scoped test
   baseline. Fix outlet context before visual changes. With A listed first and
   B selected, New order must target B. Tables, tickets, and cash-up must use
   the same authorized outlet. An invalid, stale, unavailable, or forbidden
   explicit outlet must show a recovery state and never silently select A.
   Preserve the floor's existing active-tab handoff. Keep old carts, counts,
   stable operation IDs, and pending work safe across navigation and scope
   changes. Do not change normal standalone POS entry.
2. Make the sidebar and bare Food & Beverage route open Today. The daily row
   is Today, Tables, Kitchen tickets, Menu availability, and More tools when
   permitted. Keep the daily views short. Put the optional catalogue in More
   tools only. Put optional daily shortcuts on Today only when enabled and
   allowed. If a Today count cannot be verified for that outlet, use an action
   link without a count. Preserve server-confirmed activation, roles, package
   checks, version checks, and retained history. Use plain Lodge wording.
3. Reuse the existing POS, Stock, Reports, Expenses, menu, floor, and ticket
   components and contracts. Link to the canonical destination and return to
   Today with the same outlet. Preserve legacy Lodge deep links. Fix enabled
   module links to open the exact tab, including settlement at close?tab=settlements.
   Keep advanced Lodge navigation out of the standalone restaurant shell.
   The current menu toggle performs a full catalogue update. Link to the
   existing authorized, scoped menu workflow for the first pass. Use inline
   availability only if a narrow, concurrency-safe contract already exists.
4. Keep all financial, stock, folio, and cash-up operations on their existing
   authoritative contracts. Preserve offline replay and stable request IDs.
   Never trade at a fallback outlet or show another outlet's stale data. If a
   shared read boundary needs work, use the smallest backward-compatible
   change. Enforce scope through authoritative reads, not just hidden controls.
   Avoid new mutation endpoints, production data, and unrelated migrations.
5. Add a rendered or interactive two-outlet regression using isolated fixtures.
   Exercise staff and manager visibility, explicit denied outlet, rapid switching,
   table resume, exact cash-up outlet, disabled modules, canonical return links,
   and standalone behavior for changed shared components. Run the plan's exact
   test/build commands and record the existing migration assertion failure
   separately if reproduced. Check one narrow Lodge layout and keyboard use.

Report the implementation, touched paths, test and build results, screenshots
if available, and any remaining verification. Record why a shared component
change does or does not affect the Bar manual. Update PROJECT_STATE.md if
required by AGENTS.md. End at review-ready local changes. Do not deploy, sign,
install, or run customer transactions or hosted database changes.
```
