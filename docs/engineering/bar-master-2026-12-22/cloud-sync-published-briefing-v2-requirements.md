# Cloud Sync published briefing v2 requirements

## Current contract

The local publication command is defined in migration 0287. It locks the local authority counter, checks the enabled Cloud Sync configuration, verifies a completed day and the sales report watermark, and writes an immutable `briefing.published` outbox event. Snapshot v1 includes sales, returns, tax, tips and optional closed-weekday comparisons. Its `coverage.expense` and `coverage.profit` values are always `false`.

The built-in owner receiver validates the v1 sales snapshot in `ownerBriefingProjection.ts`. The Manager PWA repeats the checks in `publishedBriefing.js`. Both reject snapshots with fields or coverage that do not match the v1 contract. The local cloud receiver checks the batch envelope, canonical payload hashes, event ordering and idempotency, then stores event payloads as JSON. It does not define a published-briefing field schema.

No linked or deployed Supabase `cloud_ingest.validate` definition, hosted owner receiver, or current deployment fingerprint was available in this task. The repository copy of the local receiver cannot establish that the hosted endpoint accepts a future briefing shape. Local event ingestion and owner tests do not prove hosted receipt or mobile readback.

## Required v2 snapshot

Add v2 as an explicit, versioned contract. Do not reinterpret v1 or infer coverage from missing fields.

```json
{
  "version": 2,
  "calculation_version": 2,
  "revision": 1,
  "business_date": "YYYY-MM-DD",
  "authority_id": "uuid",
  "authority_epoch": 1,
  "business_id": "uuid",
  "outlet_id": "uuid",
  "source_watermark": 0,
  "currency": "BWP",
  "timezone": "Africa/Gaborone",
  "published_at": "UTC timestamp",
  "count": 0,
  "average_cents": null,
  "amounts": {
    "gross_sales": 0,
    "returns": 0,
    "net_recorded_sales": 0,
    "tax": 0,
    "tips": 0
  },
  "coverage": {
    "closed_shift_windows": false,
    "comparable_weekdays": 0,
    "expense": false,
    "profit": false,
    "product_profit": false
  },
  "expense": {
    "expense_total_cents": null,
    "posted_document_count": null
  },
  "profit": {
    "revenue_cents": null,
    "cost_of_goods_sold_cents": null,
    "gross_profit_cents": null,
    "products": []
  },
  "comparison": null
}
```

Every nullable value must remain `null` while its corresponding coverage flag is false. When a flag is true, the relevant amounts and counts must be safe integers, complete and reconcilable. `expense_total_cents` must derive from posted expense-document journals for the business date, including linked reversals, after verifying the journal and original expense document. Other expense-account postings must not be silently labelled as expense documents.

Profit must derive from posted POS journals for the same business date. Reconcile revenue against complete sales controls, and cost against the paired COGS and inventory journal lines. Product totals may be included only when the current direct-sale and direct-return lot-cost evidence covers and reconciles to those journal totals. Unsupported, incomplete, unlinked or ambiguous product costs leave `coverage.product_profit` false and the product list empty. Do not convert missing cost evidence to zero.

The command must compute the summary under the same locked authority watermark as sales. It must preserve operation ID, owner authorization, consent, outlet scope, audit, immutable revision, payload hash and outbox sequence behavior. The phone projection must verify all v2 identities and arithmetic before storing or displaying the snapshot. Owner UI text and consent must identify the additional expense and profit fields. Existing v1 snapshots must remain readable as sales-only records.

## Hosted compatibility gate

Before claiming phone parity, inspect the deployed receiver contract and verify all of the following against the linked schema and deployment fingerprint:

1. `briefing.published` events with v2 snapshots pass hosted `receive`, `validate` and `ingest` unchanged, with the manifest and event payload hashes intact.
2. The hosted owner read returns the complete v2 snapshot only for the active owner link and matching authority, business, outlet, epoch and date.
3. The phone parser accepts the verified v2 fields, keeps v1 as sales-only, and rejects tampered, incomplete, mismatched, replayed or unsupported versions.
4. An isolated synthetic publish arrives through real Cloud Sync and is read back by the authenticated Manager PWA. Verify values against the source journals and expense documents at the recorded watermark.
5. Reconnect and retry preserve the original publication operation ID and do not create duplicate revisions or financial effects.

Until those checks pass, reporting tests against the repository receiver remain local-only evidence. No hosted deployment or production change was performed for this qualification.

## Local consumer follow-through

The PWA now accepts the explicitly versioned v2 shape and checks safe integer
totals, scope, revision, coverage and product reconciliation. It displays
unavailable coverage explicitly and retains v1 sales-only behavior. The focused
v2 and retention tests passed 8/8 and the PWA typecheck passed. The producer
still emits v1. Enabling v2 requires the producer, consent, receiver and hosted
readback gates above, followed by customer-guide review.
