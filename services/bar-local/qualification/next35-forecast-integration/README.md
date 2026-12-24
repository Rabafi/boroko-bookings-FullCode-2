# NEXT-35 forecast integration candidate

Uninstalled, unregistered SQL and a service-side adapter for bounded planning
and review-only drafts. No historical observations or supplier policy are
invented. The adapter requires a separately qualified observation projector and
reads an owner-approved, immutable supplier/forecast policy revision from
PostgreSQL. The candidate policy command binds terms to the product unit
identity. Policy revisions serialize with draft validation on the authority
counter. A changed policy, unit, supplier or stock snapshot invalidates review.
It uses the existing
`computeCertifiedReplenishmentForecast` calculation. The SQL stages a private
review bound to the originating device. Draft saving currently refuses with
`TILL_CATCHUP_REQUIRED`. The database watermark cannot prove that disconnected
tills have no outstanding work. A qualified live signed till-tail protocol must
hold all relevant till fences through the database commit before replacing the
fail-closed guard. Once qualified, saving may write only server-derived lines
into a draft, without creating a purchase order or changing stock. A later explicit, approved
`purchase_order.create` remains the order authority.

This candidate depends on the NEXT-35 observation and observation-authority
candidates. Before integration, qualify the observation attestor, SQL privileges,
transaction/lock ordering, endpoint registration, policy editor and operator
review UI on a guarded disposable database. Do not grant access to the private
review-staging function to application clients. The service must call it only
after recomputing the exact reviewed plan from verified evidence, within the
same transaction as its facts reads. The command must use the original
operation ID on retry. No database qualification is claimed here.

Run the small adapter tests with `node --test services/bar-local/qualification/next35-forecast-integration/adapter.test.mjs`.

The opt-in SQL fixture is imported by the existing stock-observation test.
Run it only through the guarded disposable runner with
`QUALIFY_NEXT35_FORECAST_INTEGRATION=1` and
`--test-file db-qualification-next35-stock-observations.test.mjs`.
The fixture stages a synthetic plan as the migration owner to test SQL
boundaries, including cross-device refusal and missing live till fences. It
provides no proof of a real signed observation or of the trusted service projector.
