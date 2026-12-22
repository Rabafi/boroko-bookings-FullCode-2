# Local payroll source qualification

The payroll review compares a selected frozen run to the nearest unambiguous earlier finalised run with the same calendar-month cadence or equal day count. It requires matching currency, complete rosters and reconciled exact component amounts. Missing or incompatible evidence is shown as unavailable. Employee additions and removals are labelled.

Migration 0282 serializes payroll source writes and finalisation by business. Finalisation checks the current approved roster, terms, hours and configuration against the frozen snapshot. A changed source blocks posting and rolls back the attempted journal. Existing finalised runs remain unchanged.

The isolated database fixture exercises a concurrent source transaction, a corrected approved hours version and refusal without a journal. Existing accounting regression tests also cover successful finalisation. See `db-payroll-source-fence-complete.log` and `db-payroll-source-fence.log`. The local comparison and payroll API tests and renderer and finance typechecks passed. The rendered comparison smoke passed using the locally installed Chrome and loopback fixtures, including an incompatible-currency refusal.

There is no supported cancellation or replacement lifecycle for a prepared run in the existing schema. A changed prepared run must be preserved and escalated for controlled replacement. The current period uniqueness rule prevents recalculation. No live payroll, payments, filings or deployment were performed.
