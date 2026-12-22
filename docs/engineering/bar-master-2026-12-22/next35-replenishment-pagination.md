# NEXT-35 replenishment pagination

The Stock Pro replenishment snapshot now reads all tracked products in
deterministic name and ID order. The client accepts pages only when their
business, outlet, operator, authority watermark and planning window agree.
Duplicate products, invalid cursors and incomplete responses stop planning.
The SQL cursor resolves only within the authorized business.

This removes the previous 500-product ceiling for the snapshot. Other
planning evidence limits and the existing checks on usable stock, lots and
open orders still apply. Complete trading-day and stockout evidence remains
separately unqualified.

Manual impact: Existing Stock Pro planning now supports larger catalogues.
There are no new controls or steps. Customer guidance should retain the
instruction to refresh when stock changes during planning. Approved guide
packaging and independent qualification remain pending.

Focused client and migration-pin tests passed. The new database regression
for equal-name products and invalid cursors requires an isolated PostgreSQL
run. Packaged and deployed behavior have not been verified.
