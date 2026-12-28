# Reviewed forecast draft candidate

This uninstalled SQL overlay requires the NEXT35 stock-observation,
observation-authority and forecast-integration candidates. It is never loaded
by the application and grants no runtime access. Verify its source with
`node services/bar-local/qualification/next35-reviewed-draft/generate.mjs --check`.

The existing staged review is bound to the authority, outlet, owner, device,
source watermark, expiry, supplier and expected draft version. The owner
explicitly confirms that review. A successful save retains an immutable
revision and the original operation receipt. Replays reuse the original
operation ID. No purchase order, stock movement or payment is created.
An actual purchase order still requires the existing independent
`inventory.approve` approval.

The original live-till fence remains mandatory and currently refuses every
save. A current database watermark cannot prove disconnected till tails.
Production integration requires a qualified signed till protocol, trusted
server-side forecast recomputation and staging, reviewed registry and UI
contracts, and an independently verified transaction-bound fence.

The guarded fixture uses synthetic facts and a transaction-bound test double
for the positive SQL path. It checks refusal without a fence, owner scope,
confirmation, replay, version conflicts, changed facts, immutable revisions,
and unchanged order/stock counts. It cannot prove the live protocol or actual
forecast evidence. Run only through the disposable database runner with
`--test-file db-qualification-next35-reviewed-draft.test.mjs` when its 4 GiB
preflight passes. PostgreSQL qualification has not run.
