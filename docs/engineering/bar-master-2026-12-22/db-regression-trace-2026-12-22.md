# Database regression trace

## Resumed verification

The corrected A selection passed 92/92 and B passed 23/23 on separate
identity-checked disposable clusters. Both stopped successfully and retired
their data. Their full outputs are `db-a-resumed-service-tests.log` and
`db-b-resumed-service-tests.log`.

The first physical retry passed the encrypted restore assertions but failed
runner cleanup after the test replaced its source process. The runner now
starts the physical fixture with archiving enabled and the test reloads the
archive command without restarting its source. The Windows restricted-token
fallback applies only to a newly materialised, identity-checked drill clone.
See `db-physical-final.log` for the final runner outcome. The earlier failure
and successful assertions remain in `db-physical-failed-service-tests.log`
and `db-physical-resumed-service-tests.log`.

The 51-file A selection ran against a disposable, identity-checked PostgreSQL
cluster. The service build and bootstrap passed. The test result was 80/92
with 12 failures and no skips. The complete output is in
`db-a-current-service-tests.log`. The runner stopped the cluster. The B and
physical selections did not start because the retained A data reduced free
space below the runner's 4 GiB preflight. Only positively stopped, identity-
verified disposable data was retired. Logs and identities were preserved.

Nine failures shared the missing Stock & Purchasing Pro grant in synthetic
fixtures that requested Accounting & Workforce or stock features. The owner
switch contract requires the prerequisite grant. Fixtures now explicitly
install the required synthetic grants while negative entitlement cases retain
their denied scope.

The licence-policy case exposed duplicate expense validation taking precedence
over the owner entitlement gate. The expense command wrapper now checks the
owner gate for new operations and preserves committed replays. The privilege
test exposed runtime access to a private helper. Its execute privilege was
removed and the exact allowlist was reconciled. The terminal case exposed stale
compiled contracts. The service and contracts must be rebuilt together before
running the HTTP adapter tests. A parity fixture now supplies the required
catalogue price-preview filters.

The focused rerun includes the failed cases and the new count, pricing,
recurring expense, briefing and payroll tests. The payroll supersession
lock-order correction was made after that run started and requires a separate
fresh-cluster concurrency retest. Final A, B and physical results are recorded
in the qualification report.
