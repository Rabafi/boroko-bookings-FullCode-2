# Bar manual impact — expense briefing

Status **Required** for the next reviewed guide candidate. Approved PDFs and the manifest remain unchanged.

- Manual — Manage > Today shows the largest changes among active expense accounts with positive comparable weekday medians. Review the amount, percentage and source journals. The comparison covers posted expense documents and excludes payroll, cost of goods sold and manual journals.
- Quick-start — No opening, selling, closing or urgent recovery step changes. This accounting review is covered in the manual.
- Screenshots — S45 shows the fictional expense comparison and source link. Verify the caption and placement during guide review.
- Verification — `tests/bar-local/daily-expense-briefing.test.mjs` and `tests/bar-local/daily-profit-briefing.test.mjs` cover scoped, reconciled evidence. `tests/bar-briefing-expense-rendered.test.mjs` covers the visible comparison and source link.

Product-level price, mix and cost contributions remain unavailable without posted product-level COGS and revenue attribution. The current source-to-ledger sale writer posts revenue, tax and tips without product-level COGS. Recipe costs and purchasing spend cannot establish posted COGS. Review the source contracts before making any further attribution claim.
