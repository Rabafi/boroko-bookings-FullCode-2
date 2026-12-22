# Stock and catalogue price review

## Local implementation

Routine and lot counts record observations without changing stock. An independently approved variance checks the original stock revision. Lot reviews also check the product, lot and conversion revisions and retain the existing liquor variance report record. Aggregate shortages with multiple on-hand lots require lot-specific reconciliation. Old committed operations remain replayable.

Blind lot sheets return identity and revision fields without recorded quantities or costs. Review lists show conflicts after intervening stock movement. Owner-disabled Stock Pro records are excluded from the review list.

Bulk pricing is available to the local owner with menu permission. The preview binds selected IDs, current prices, cost and pack context, tax setting and effective business date. A separate manager approves the exact batch. The transaction refuses a changed preview and applies all selected prices together. The current implementation supports the current business date only. Prospective changes can be reviewed as a new audited batch. Scheduled changes and a dedicated reversal control remain unqualified.

## Evidence

- `stock-price-contract-tests.log` records focused client, registry and blind-sheet tests.
- `catalogue-price-rendered.log` records the isolated browser preview and original-operation recovery test.
- PostgreSQL evidence is recorded by the isolated runner logs. No customer data or live prices were changed.
- Source instructions were updated in the manual and quick-start manuscripts. Approved PDF, screenshot and packaged-guide qualification remain separate release steps.
