# Sale command truth table (F39)

Verified against `packages/bar-contracts/src/registry.ts`, claim wrappers
0139/0142/0241/0242, bindings 0218/0219/0222/0233/0257/0259/0267 and the DB
suites `db-menu-advanced`, `db-claim-refusal-fallthrough`,
`api-sale-terminal-enforcement`, `db-concurrency`. Loyalty combinations are
deferred (W13/F34) and excluded.

| Path | Quote required | Promotion | Manual discount | Card tender without terminal intent | Notes |
|---|---|---|---|---|---|
| `sale.commit` counter (no `tab_id`) | **Yes** — verified `sales.quote` hash; missing/invalid format → `SALE_QUOTE_REQUIRED`, stale → `SALE_QUOTE_STALE` (recorded refusal, 0241/0259) | Allowed with quote bound to the promotion; unknown/inactive/expired/future/min-spend/not-applicable refuse by name | `discount_amount > 0` requires the quote path; percent discount requires approval evidence (`assert_discount_policy`) | Refused when a card intent is recorded for this checkout (0233/0257 binding); pure manual cash needs no intent | Tender total must equal authoritative total exactly |
| `sale.commit` with `tab_id` | **Refused** — `SALE_QUOTE_REQUIRED` "Saved tab settlement must use its own current tab quote" (0241) | n/a (refused before pricing) | n/a | n/a | Tab sales settle only via `tab.settle` |
| `tab.settle` | **Yes** — `tabs.settlement_quote` hash bound to tab + version + lines + tip/discount | **Refused** — promotion on tab settle is unsupported by the quote contract → `TAB_QUOTE_REQUIRED` (promotions apply on counter sales) | Discount/tip are quote-bound fields; changing them stales the quote | Same 0233/0257 binding; terminal intent must match tab + version | One settlement per tab version; replay returns the same receipt |
| `sale.return` / `sale.void` | n/a (original-line referenced) | Original promotion reversed from original lines | n/a | n/a | Tip-only void supported (0245/0246); original sale immutable |
| `sale.comp` | Approval-bound comp path (existing contract) | n/a | n/a | n/a | Unchanged by F39 |

Unreachable branches retained for recovery compatibility (e.g. dormant
tab-promotion branch in 0222) are not reachable from either till's current
payloads; do not wire UI to them.
