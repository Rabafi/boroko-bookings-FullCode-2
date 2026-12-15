-- Promotion must consume the service-verified, device-signed current watermark
-- for every till registered to this Bar after the external old-host fence.
-- The service verifies the Ed25519 signatures and completion-file HMAC; this
-- database backstop binds the exact receipt set to the live device registry and
-- provider's final WAL boundary in the same promotion transaction.
BEGIN;

CREATE OR REPLACE FUNCTION bar_local.guard_recovery_replacement_till_freshness()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_proof jsonb;
  v_expected_count integer;
  v_proof_count integer;
  v_distinct_count integer;
  v_distinct_challenge_count integer;
  v_distinct_hold_count integer;
BEGIN
  IF jsonb_typeof(NEW.evidence) IS DISTINCT FROM 'object'
     OR NEW.evidence->>'method' IS DISTINCT FROM 'offline_candidate_restore'
     OR NEW.evidence->>'candidate_id' IS DISTINCT FROM NEW.candidate_id::text
     OR NEW.evidence->>'business_id' IS DISTINCT FROM NEW.business_id::text
     OR NEW.evidence->>'authority_id' IS DISTINCT FROM NEW.authority_id::text
     OR NEW.evidence->>'authority_epoch' IS DISTINCT FROM NEW.previous_authority_epoch::text
     OR NEW.evidence->>'provider_proof_sha256' IS DISTINCT FROM NEW.proof_sha256
     OR NEW.evidence->>'device_freshness_completion_sha256' IS NULL
     OR NEW.evidence->>'device_freshness_completion_sha256' !~ '^[0-9a-f]{64}$'
     OR jsonb_typeof(NEW.evidence->'device_freshness_proofs') IS DISTINCT FROM 'array'
     OR COALESCE((NEW.evidence->>'restore_verified')::boolean, false) IS NOT TRUE
     OR NEW.evidence->>'device_journals' IS DISTINCT FROM 'reconciled'
     OR NEW.evidence->>'pending_operations' IS DISTINCT FROM 'reconciled' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'AUTHORITY_FENCED: replacement is missing a complete signed till-freshness proof set';
  END IF;

  v_proof := NEW.evidence->'old_primary_fence_proof';
  IF jsonb_typeof(v_proof) IS DISTINCT FROM 'object'
     OR NEW.evidence->>'device_freshness_final_primary_lsn' IS DISTINCT FROM v_proof->>'final_primary_lsn'
     OR v_proof->>'final_primary_lsn' IS NULL
     OR v_proof->>'final_primary_lsn' !~ '^[0-9A-Fa-f]{1,8}/[0-9A-Fa-f]{1,8}$'
     OR v_proof->>'completed_at' IS NULL
     OR v_proof->>'proof_type' IS DISTINCT FROM 'old_host_power_and_storage_fenced' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'AUTHORITY_FENCED: the till freshness set does not bind to the verified final primary WAL boundary';
  END IF;

  -- Device pairing and this promotion take the authority/failover locks first.
  -- Freeze the registry while comparing the proof set so a concurrent pairing
  -- cannot add an unaccounted till between validation and epoch advancement.
  LOCK TABLE bar_local.devices IN SHARE MODE;
  SELECT count(*)::integer INTO v_expected_count
    FROM bar_local.devices WHERE business_id = NEW.business_id;
  SELECT count(*)::integer, count(DISTINCT item->>'device_id')::integer,
         count(DISTINCT item->>'challenge_id')::integer, count(DISTINCT item->>'hold_id')::integer
    INTO v_proof_count, v_distinct_count, v_distinct_challenge_count, v_distinct_hold_count
    FROM jsonb_array_elements(NEW.evidence->'device_freshness_proofs') AS item;
  IF v_expected_count < 1 OR v_expected_count > 10000
     OR v_proof_count <> v_expected_count OR v_distinct_count <> v_expected_count
     OR v_distinct_challenge_count <> v_expected_count OR v_distinct_hold_count <> v_expected_count THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'AUTHORITY_FENCED: not every registered till has one unique freshness receipt';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM bar_local.devices AS d
     WHERE d.business_id = NEW.business_id
       AND (d.status IS NULL OR d.status NOT IN ('active', 'revoked') OR NOT EXISTS (
         SELECT 1
           FROM jsonb_array_elements(NEW.evidence->'device_freshness_proofs') AS item
          WHERE item->>'device_id' = d.id::text
            AND item->>'outlet_id' = d.outlet_id::text
            AND item->>'journal_key_fingerprint' = d.journal_public_key_fingerprint
       ))
  ) OR EXISTS (
    SELECT 1
      FROM jsonb_array_elements(NEW.evidence->'device_freshness_proofs') AS item
     WHERE jsonb_typeof(item) IS DISTINCT FROM 'object'
        OR item->>'version' IS DISTINCT FROM '1'
        OR item->>'candidate_id' IS DISTINCT FROM NEW.candidate_id::text
        OR item->>'outlet_id' IS NULL OR item->>'outlet_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        OR item->>'device_id' IS NULL OR item->>'device_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        OR item->>'package_id' IS NULL OR item->>'package_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        OR item->>'challenge_id' IS NULL OR item->>'challenge_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        OR item->>'hold_id' IS NULL OR item->>'hold_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        OR item->>'bundle_sha256' IS NULL OR item->>'bundle_sha256' !~ '^[0-9a-f]{64}$'
        OR item->>'nonce_sha256' IS NULL OR item->>'nonce_sha256' !~ '^[0-9a-f]{64}$'
        OR item->>'journal_sha256' IS NULL OR item->>'journal_sha256' !~ '^[0-9a-f]{64}$'
        OR item->>'journal_key_fingerprint' IS NULL OR item->>'journal_key_fingerprint' !~ '^[0-9a-f]{64}$'
        OR item->>'provider_proof_sha256' IS DISTINCT FROM NEW.proof_sha256
        OR item->>'final_primary_lsn' IS DISTINCT FROM v_proof->>'final_primary_lsn'
        OR item->>'journal_last_sequence' IS NULL OR item->>'journal_last_sequence' !~ '^(0|[1-9][0-9]{0,15})$'
        OR (item->>'journal_last_sequence')::numeric > 9007199254740991
        OR item->>'journal_row_count' IS DISTINCT FROM item->>'journal_last_sequence'
        OR COALESCE((item->>'device_signature_verified')::boolean, false) IS NOT TRUE
        OR COALESCE((item->>'hold_committed')::boolean, false) IS NOT TRUE
        OR item->>'challenge_issued_at' IS NULL OR item->>'challenge_expires_at' IS NULL OR item->>'response_signed_at' IS NULL
        OR item->>'challenge_issued_at' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
        OR item->>'challenge_expires_at' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
        OR item->>'response_signed_at' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
        OR item->>'hold_committed_at' IS NULL
        OR item->>'hold_committed_at' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
        OR (item->>'challenge_expires_at')::timestamptz - (item->>'challenge_issued_at')::timestamptz <> interval '2 hours'
        OR (item->>'challenge_issued_at')::timestamptz < (v_proof->>'completed_at')::timestamptz
        OR (item->>'hold_committed_at')::timestamptz < (item->>'challenge_issued_at')::timestamptz
        OR (item->>'hold_committed_at')::timestamptz > (item->>'response_signed_at')::timestamptz
        OR (item->>'response_signed_at')::timestamptz < (item->>'challenge_issued_at')::timestamptz
        OR (item->>'response_signed_at')::timestamptz > (item->>'challenge_expires_at')::timestamptz
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'AUTHORITY_FENCED: a till freshness receipt is malformed or does not match the registered device, outlet, key, fence and final WAL';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION bar_local.guard_recovery_replacement_till_freshness() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_recovery_replacement_till_freshness() FROM PUBLIC;
DROP TRIGGER IF EXISTS guard_recovery_replacement_till_freshness ON bar_local.recovery_replacement_proofs;
CREATE TRIGGER guard_recovery_replacement_till_freshness
  BEFORE INSERT ON bar_local.recovery_replacement_proofs
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_recovery_replacement_till_freshness();

COMMIT;
