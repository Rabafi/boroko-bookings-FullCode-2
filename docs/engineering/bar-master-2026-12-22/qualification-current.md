# Bar and Command Central qualification · 23 December 2026

## Current local source

All 38 master steps and 157 active source cards are mapped. Their acceptance remains partial and all three phase gates are open. The [checkpoint](checkpoint.md) and [crosswalk](source-crosswalk.csv) retain the original obligations. The [pre-commit worktree identity](card-candidate-source-identity.json) records the source fingerprint and base commit.

The source now includes a scoped Slow movers review, forecast calculations that require verified trading-day inputs, reconciled product-profit rounding, restricted signed-out diagnostics and recovery guidance for a lost escrow session. It also adds Bar-only keyboard focus and long-label wrapping. The recovery wizard preserves the candidate and directs the operator to support when the in-memory escrow selection is unavailable. It cannot restore that selection after a restart. The rendered count-recovery fixture checks the original operation ID and prevents a different operator from retrying it.

[Typechecks and affected builds](build-typecheck-refined.json) passed for contracts, service, finance, storage, Main, renderer, hospitality POS and Manager PWA. The [staged service verification](stage-final-source-verify.log) matched 285 migrations through 0294, 160 commands and 107 queries. The isolated PostgreSQL A, B and Physical gates passed 101/101, 24/24 and 1/1. The [focused licence gate](db-licence-guarded-final/results.json) passed 6/6. These are isolated source and service proofs.

The [final-source gate summary](card-candidate-gates-summary.json) records 14 Bar regression shards with 1,484 passed, one failed and eight skipped. The failure is the approved-guide version mismatch. The local UI gate passed 31/31. The [standalone gates](standalone-gates-final-summary.json) passed 267 Command Central checks and one rendered recovery check. The guide-behavior run passed 45 with two historical Python-engine checks skipped. The strict guide gate remains failing.

## Installer and online updates

The [refined unsigned diagnostic](installer-refined-result.json) is Windows x64 version 1.5.8, SHA-256 `E7617C8AF42F8F69797291012F77E48A99938876E7F785997423B5C581D918D7`. Its [service payload](installer-refined-payload.json), [application archive parity](installer-refined-app-parity.json) and [isolated unpacked Practice startup](installer-refined-startup.log) passed. The installer predates the final profit-rounding and escrow-guidance source changes. It was built with publishing disabled and is unsuitable for customer distribution.

The final source still needs a fresh installer. The [guarded packaging preflight](installer-card-preflight.json) required 4 GiB and found 3,245,649,920 bytes, a shortfall of 1,049,317,376 bytes. No final installer was created. Recent verified retirement receipts cover the [redundant unpacked output](installer-20261223-refined-unpacked-retirement.json) and [generated server stage](installer-20261223-refined-server-retirement.json). The source build subsequently recreated the verified stage. Remaining installers, database fixtures, recovery material, dependencies and Git objects were preserved. Check available space before retrying packaging.

The [authorized GitHub feed check](online-feed-current.json) reached the hospitality POS channel and rejected the current release without a signed manifest. Controlled signed-update tests cover approval, rejection, interruption and retry. A newer authorized signed release with provisioned public trust and a disposable Windows installation are still needed for a real installed upgrade. The existing Windows guest was left untouched.

## Outstanding qualification

The approved guide manifest covers 1.5.7, and canonical approved PDFs are absent. Current draft PDFs and fictional captures remain unapproved. Packaged ordinary-user offline guide access is unproved. A clean NSIS installation, Windows service provisioning, populated installed upgrade and rollback, physical peripherals, independent role usability, complete trading-day and connected soak, and staged Cloud Sync receipts remain open.

The [projection benchmark](next38-projection-benchmark-20261223.json) records 30 warm CPU samples per path. The [rendered fixture](next38-rendered-fixture-card-candidate.json) records 30 warm scan, line-add and lookup samples with a synthetic ProductCard. Background load was not controlled. The fixture excludes real scanner hardware, the full terminal, authority checks, LAN, payment and close. Neither establishes the complete performance budgets. Complete trading-day and stockout evidence and return-level product attribution remain open. See the [open contracts](next35-36-open-contracts.md).

Growth & Multi-Outlet, W13, F34 loyalty and Growth-specific W14 remain deferred. No production migration, deployment, real payment, entitlement grant, signing, public release or outbound message was performed.
