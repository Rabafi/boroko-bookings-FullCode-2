# NEXT-36 posted expense comparison

The optional explanation uses the same five business dates, scoped operator,
device, role, committed watermark and freshness checks as the verified sales
comparison. It requires accounting read access. It reads complete local journal
pages, then verifies each expense document against its account, amount and
original or reversal journal ID. Previously deactivated expense accounts remain
included. Voids count on their journal posting date. The three largest absolute
account changes are displayed against the four-day median in integer cents,
with links to the scoped ledger. No materiality threshold is assumed.

The comparison is withheld if a source cannot be reconciled, authorization or
scope changes, a page is incomplete, more than three pages per query or 30 source
postings are needed, or the watermark differs. The expense explanation is
recomputed from the local service and is not persisted in the briefing cache.
Payroll, COGS and manual journals are excluded from this document-based view.

Product profit attribution remains unavailable. Existing aggregate COGS evidence
does not establish complete product-level revenue, discount, return and cost
allocation for the comparison dates. No profit explanation is inferred.

Focused fixture tests cover balanced postings, voids, inactive accounts, scope,
freshness, pagination and source mismatches. See the accompanying test and
typecheck logs. Local database integration for this expense reader has not yet
been independently qualified. No hosted or production data was used.
