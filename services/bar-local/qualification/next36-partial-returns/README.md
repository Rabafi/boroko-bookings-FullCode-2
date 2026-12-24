# NEXT-36 cumulative return cost candidate

The existing 0244 function rounds each return independently. A sale of three
units at 0.3333 cost posts 1.00; three individual returns post 0.33 each.
0060 and 0075 lock the original sale and line and cap cumulative quantities.
0295 checks linked return evidence and independently rounds each journal.

`candidate.sql` is a review candidate. Its earlier ordinary-return version
passed an isolated fixture. The extended file set below remains unqualified.
It preserves existing journals, locks the original sale, checks direct source
lots and prior cost journals, and calculates the current reversal from the
rounded cumulative restored cost less prior posted reversals. Waste remains
unreversed. Unsupported recipes and duplicate-product lines retain the 0244
path and remain unqualified for cumulative rounding. Missing or inconsistent
linked evidence requires reconciliation. Historical rounding differences of at
most one cent may be reflected in a later return. Larger differences between
previously posted cost and rounded prior restored cost fail closed for explicit
accounting reconciliation. The one-cent policy requires accounting review.
The candidate checks active mappings before a nonzero reversal, because the
existing writer otherwise omits the COGS pair. Zero-cost original sales have no
COGS pair by design. A nonzero original with no matching posted pair requires
reconciliation.

Post-close corrections use `post-close:<sale>:line:<line>` references.
`post-close-trigger.sql` restates the 0107 trigger and accepts this prefix
only for an executing, same-scope post-close operation against a closed
original shift. The candidate's cost reader verifies the matching allocation
and reference. Existing unlinked historical restocks are not repaired.
`product-allocation.sql` assigns posted cents to verified raw product costs
by largest remainder, with UUID tie-breaking. `product-evidence.sql` adapts
the 0294/0295 readers to use that allocation and validate post-close links.
The allocation policy and historical adjustment behavior require accounting
review. Do not deploy these files as written.

The fixture checks three partial returns, exact operation replay, two lot
costs, zero-cost lots, missing account mappings and competing returns using
separate runtime connections. It also corrupts balanced historical postings
in both directions and checks that subsequent returns fail without consuming
quantity. Its new case checks two products through an
ordinary return, a post-close return and a post-close void, including posted
cent totals and source lot links. It applies the
candidate only after the harness verifies the disposable cluster identity.
The extended fixture has not been run. Run only with the guarded isolated runner and its disk
and shutdown safeguards. A temporary test entry in `services/bar-local/tests`
can import `../qualification/next36-partial-returns/qualify.mjs` and be selected
with `--test-file <entry>.test.mjs`. The existing qualification entry is
`db-qualification-next36-partial-returns.test.mjs`.

Before integration, review the SQL and run the fixture on a fresh guarded
cluster. Once qualified, install as the next forward migration and retain the
fixture as a normal test that verifies the migration checksum instead of
applying the candidate itself. Re-run the full database and upgrade gates.
Until the successor is qualified, 0295 can withhold product evidence for a
residual-cent return. Qualify missing accounts, zero-cost lots, historical
returns, waste, mixed products, recipes and post-close paths separately.
Zero-cost journal pairs, duplicate-product lines, recipe components and
unlinked historical restocks remain outside this attribution candidate.
