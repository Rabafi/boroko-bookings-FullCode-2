# NEXT-35 manual replenishment review preview

The local Bar purchase-suggestions page provides a read-only preview of selected
manual-target quantities for one supplier. It re-reads the complete scoped
suggestions and planning balances and checks the authority, session scope,
watermark, date, supplier and product revisions, units, quantities, cost and
expiry information before displaying the preview. A changed or incomplete
source requires refresh and another review. Planned selections cannot invoke
the existing manager-approved purchase-order command.

Focused local tests cover the 36 / 8 / 12 / 12 example, partial receipt,
late inbound exclusion, pack arithmetic, mismatched scope or supplier,
duplicates, missing evidence and stale quantities. The existing forecast
calculation tests also pass. The focused rendered-route test now passes with
changed supplier and watermark responses and an outlet switch during a pending
refresh. It verifies that the preview issues no order command. Installed
verification remains outstanding.

The preview is not a durable draft. No purchase order, stock movement or
outbound message is created by this action. A durable draft needs a scoped
server contract with atomic revision revalidation, uniqueness per supplier
and review window, stable operation IDs and audit/retry tests. Existing
purchase-order creation records an ordered, manager-approved order and cannot
serve as the draft operation.

Historical saleable availability remains uncertified. Opening and closing
attestations, all stock-affecting changes and till catch-up require trusted
authoritative observation sources before matching-weekday forecasts can be
published. Earlier unknown days must remain unknown. Query-plan and large
catalogue evidence, installed qualification and the full NEXT-35 gate remain
open.

An uninstalled SQL draft candidate and guarded synthetic database fixture live
under `services/bar-local/qualification/next35-reviewed-draft`. The candidate
requires a transaction-bound live-till fence and trusted forecast staging. Its
current fence refuses saves. The synthetic fixture has not run on PostgreSQL
because the disk preflight has insufficient space. No draft saving is exposed
in the application.
