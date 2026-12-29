# Recipe sale cost evidence candidate

This uninstalled, read-only function supports only immediate recipe-only sales
with complete 0188 immutable component and lot evidence. It returns raw costs
by sold menu product, after checking the scoped posted journal and source cost.
It deliberately rejects mixed baskets, tabs, missing historical evidence,
different lot and movement costs, and incomplete component chains.

The function is not wired into 0298. `allocate-cents.mjs` provides a candidate
largest-remainder allocation of positive raw costs to the exact posted cents.
It requires independently validated posted revenue/cost and matching business,
outlet, journal, sale and operation identifiers. It rejects inconsistent totals,
duplicate products and unsafe numeric values. Equal remainders use UUID order.
It does not establish that caller-provided evidence is authentic. Integration
must obtain both inputs from the scoped database readers in the same snapshot.
The accounting allocation policy still needs review before integration.
Recipe returns, waste, post-close
corrections and historical reconstruction remain unsupported. Never infer
past ingredient use from the current recipe.

The guarded `db-qualification-next36-recipe-evidence.test.mjs` applies the
candidate to a disposable PostgreSQL fixture. Run it only through
`run-isolated-db.mjs` with the normal 4 GiB floor. No database qualification
has been completed for this candidate.

Run the synthetic allocation checks with
`node --test services/bar-local/qualification/next36-recipe-attribution/allocate-cents.test.mjs`.
