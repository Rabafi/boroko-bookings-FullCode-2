# NEXT-35 stock observation candidate

This SQL is a forward-only candidate, outside the installed migration chain.
The fixture uses the guarded disposable database harness and synthetic
attestations. On 23 December the stock fixture passed in isolated run
`2026-12-23T08-51-53-349Z-ff0177ea`. The combined run exited 1 because a
separate handshake test hit its login rate limit. See
`docs/engineering/bar-master-2026-12-22/next35-candidate-db.log`.
This does not qualify the unregistered service integration or real attestations.

## Integration requirements

1. Register the fixture with the isolated runner and run it only with the
   project's free-space guard and a newly created, identity-checked cluster.
   Review the candidate against the latest migration head before assigning a
   sequence. Preserve installed migration bytes.
2. Implement a trusted service collector for actual outlet opening and closing.
   Capture each boundary synchronously in its own transaction through the
   private function. Scheduled hours and sales alone cannot certify opening.
   A complete day requires ordered boundary pairs and independent evidence
   that no actual intervals were omitted. Closed days need an explicit,
   independently verified closed-day contract. This candidate leaves them
   unknown.
3. Implement service-side verification of signed current journal tails and
   terminal operation reconciliation for every registered till in the outlet.
   Only then may the trusted collector append an attestation binding the
   exact boundary IDs, scope, epoch and verified evidence digest. The SQL
   checks the registered device set, key fingerprints and matching sequence
   fields. It does not verify signatures, journal contents or completeness of
   actual opening intervals itself. Do not grant direct runtime table writes
   or allow a client to assert a proof.
4. Register the reviewed read in the service dispatcher only after the above
   proof producer is qualified. It returns raw evidence, not a forecast.
   Convert each transaction's lot and movement changes to the reducer's
   normalized events, using the frozen unit and calendar revision. Resolve
   expiry using the authoritative outlet calendar and its exclusive
   boundary. Reject unsupported reasons, ambiguous movement linkage,
   quarantined returns and incomplete transitions conservatively. Pass only
   verified reducer results to the forecast helper.
5. Compare both watermark and snapshot identity on every page and restart
   the entire read on change. Snapshot identity is intentionally conservative
   and can change due to unrelated database writes. Qualify pagination,
   large-catalogue query plans and bounded retry under trading load.
6. Qualify the per-product advisory and product-row locks with concurrent
   checkout, unit edits, boundary capture and recovery. Measure write-path
   overhead, deadlock retries, retention and backup growth. The capture
   triggers currently run for all products and have not been load-qualified.

Prior dates remain unknown. A legacy lot opening is a current snapshot and
cannot supply historical availability. Late sales or returns invalidate the
affected date. No customer data or live service is authorized for testing.
