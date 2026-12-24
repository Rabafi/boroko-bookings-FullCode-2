# NEXT-36 return cost qualification

## Result on 23 December 2026

The isolated candidate test passed for direct tracked products. It exercised
three fractional-cost partial returns, exact operation replay, two unequal-cost
lots, competing returns, a zero-cost lot and a missing active account. The
missing-account refusal left the original line unconsumed; a new approved
operation succeeded after the account was restored. This is candidate evidence
only. The installed migration head remains 0296 and the candidate has not been
installed or included in the installer. NEXT-36 and F12 remain partial.

The guarded run `2026-12-23T08-51-53-349Z-ff0177ea` logged the candidate pass in
`.tmp/bar-isolated-tests/2026-12-23T08-51-53-349Z-ff0177ea/service-tests.log`.
The combined run exited 1 because the separate real-client handshake test hit
`RATE_LIMITED`; the stock candidate test also passed. The runner confirmed
shutdown. The candidate SQL SHA-256 was
`08D93D2B24D13E78B9BC1C4CE81D32B791FE9656E358E393B70A1103BBE41E37` and the
fixture SHA-256 was
`96AE2378B33A6BD34580868743ED5B37FA64A7639C397CA3C061BCF7DC85C995`.
The service-test log SHA-256 was
`3E6505B639F3ED5B1F2E13141410B1E4687115C9BCCC1C4EE86E9C2AEF6DF47E`.
The run used the guarded disposable database runner and applied the candidate
only after verifying the synthetic cluster identity.

## Remaining integration risks

- 0295 reports linked ordinary direct returns. Its per-product rounding can
  withhold attribution when the candidate's cumulative reversal differs by a
  cent from the independently rounded product amount. A forward change must
  reconcile every row to the actual posted journal without inventing cost.
- Post-close correction references have a `post-close:` prefix. The current
  lot trigger only links ordinary `<sale>:line:<line>` references, so those
  restocks have no verified original lot link. The candidate fails closed on
  such restocks. A reviewed forward trigger change and tests for mixed
  ordinary/post-close history are needed before installation.
- The journal writer can omit nonzero COGS if mappings are missing. The
  candidate checks active mappings on its direct-product path. Existing
  historical journals with missing pairs require reconciliation. Zero-cost
  originals legitimately have no pair. Recipe and duplicate-product cases
  retain the previous path and have no cumulative-cost qualification.
- Prior journals are never rewritten. The candidate may allocate a historical
  rounding difference to a later eligible return. The accounting policy and
  treatment of historical discrepancies require review before rollout.
- Waste must never create inventory or reverse the same cost twice. Unknown
  historic costs, unlinked quarantine and unsupported recipe components must
  remain explicit exceptions or unattributed amounts.

## Proposed forward qualification matrix

| Original card | Required evidence before promotion |
| --- | --- |
| F12 | Compare unequal lots, fractional returns, last-unit residual, multiple recipe ingredients, split/merged tabs, waste and unknown historical cost. Match stock, original and correction journals to the smallest supported currency unit. |
| F02 | Exercise both clients and ordinary/post-close return and void with original tax, discount, mixed tender, retained tip and tip-only correction. Race competing returns, replay the winning operation after restart, verify the losing approval remains unconsumed and the original receipt stays immutable. |
| NEXT-19 | Install a forward migration only after reviewed SQL passes on fresh and populated predecessor databases. Check account type, mapping changes, journal balance and source identity, transaction rollback on refusal, and idempotent rerun. Rebuild both clients and Main Server together and repeat the capabilities and upgrade gates. |
| NEXT-36 / W14 | Attribute only verified direct product amounts, including the residual. Test one and multiple products, missing/duplicate evidence, different posting dates and restricted access. Compare journal, report, Today and authorized phone snapshot. Show uncovered totals separately. Verify no double subtraction after voids or corrections. |
| W12 | Preserve permission-gated accounting drill-down, exact source and period, and safe return to the same filter. Test disabled Accounting, restricted staff and disconnected use. |

Promotion also requires full affected database gates and packaged upgrade
verification. Keep the original operation identities, approval policy and
outlet isolation. No production migration, customer data or release approval
is established by this isolated result.

## 24 December qualification boundary

The uninstalled product-evidence guard now checks cumulative per-product costs
against the original attributed cents. The prior 2/2 PostgreSQL run predates
that guard and the new sub-cent tie fixture. Re-run the guarded candidate
tests before making any claim about the new SQL. Zero-cost and ambiguous
historical journals remain unqualified. No installed migration or policy
approval is implied.

The later [guarded allocation-ledger run](next36-allocation-ledger-20261224-retry.log)
passed [2/2 tests](next36-allocation-ledger-tests-20261224.log), including
multi-product, multi-lot rounding and exact replay. [Shutdown](next36-allocation-ledger-stop-20261224.log)
was confirmed. The first run exposed and then corrected a PL/pgSQL parsing
error. This candidate still needs accounting policy review, broader correction
coverage and a reviewed forward migration before installation.

The local PWA now validates and conditionally displays v2 expense and profit
coverage. Focused v2 and retention tests passed 8/8 and the PWA typecheck passed.
The producer still emits v1 and hosted acceptance remains unverified. See
[the v2 contract](cloud-sync-published-briefing-v2-requirements.md).
