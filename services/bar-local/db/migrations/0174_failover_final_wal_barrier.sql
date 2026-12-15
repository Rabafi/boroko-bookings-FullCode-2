-- Bind automatic failover to the old primary's final flushed WAL position.
-- A proof must be provider-signed after old storage writes are revoked. The
-- service independently verifies that signature and waits for candidate
-- replay through this exact position before asking SQL to promote.

BEGIN;

CREATE OR REPLACE FUNCTION bar_local.service_failover_promote_witness(
  p_epoch bigint,
  p_evidence jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_proof jsonb;
  v_lsn_pattern constant text := '^[0-9A-Fa-f]{1,8}/[0-9A-Fa-f]{1,8}$';
BEGIN
  v_proof := p_evidence->'old_primary_fence_proof';
  IF p_epoch IS NULL OR p_epoch <= 0
     OR p_evidence->>'method' IS DISTINCT FROM 'automatic_witness'
     OR COALESCE((p_evidence->>'witness_epoch')::bigint, -1) <> p_epoch
     OR jsonb_typeof(v_proof) IS DISTINCT FROM 'object'
     OR COALESCE((v_proof->>'previous_epoch')::bigint, -1) <> p_epoch - 1
     OR COALESCE((v_proof->>'promotion_epoch')::bigint, -1) <> p_epoch
     OR v_proof->>'cluster_id' IS DISTINCT FROM p_evidence->>'witness_cluster'
     OR v_proof->>'candidate_instance_id' IS DISTINCT FROM p_evidence->>'candidate_instance_id'
     OR v_proof->>'candidate_process_id' IS DISTINCT FROM p_evidence->>'candidate_process_id'
     OR p_evidence->>'previous_authority_epoch' IS DISTINCT FROM (p_epoch - 1)::text
     OR v_proof->>'old_instance_id' IS NOT DISTINCT FROM v_proof->>'candidate_instance_id'
     OR v_proof->>'old_process_id' IS NOT DISTINCT FROM v_proof->>'candidate_process_id'
     OR NULLIF(v_proof->>'provider_id', '') IS NULL
     OR NULLIF(v_proof->>'proof_id', '') IS NULL
     OR NULLIF(v_proof->>'signature', '') IS NULL
     OR NULLIF(v_proof->>'cluster_id', '') IS NULL
     OR NULLIF(v_proof->>'old_instance_id', '') IS NULL
     OR NULLIF(v_proof->>'old_process_id', '') IS NULL
     OR NULLIF(v_proof->>'candidate_instance_id', '') IS NULL
     OR NULLIF(v_proof->>'candidate_process_id', '') IS NULL
     OR COALESCE((v_proof->>'old_host_powered_off')::boolean, false) IS NOT TRUE
     OR COALESCE((v_proof->>'old_storage_write_access_revoked')::boolean, false) IS NOT TRUE
     OR NULLIF(v_proof->>'completed_at', '') IS NULL
     OR COALESCE(v_proof->>'final_primary_lsn' ~ v_lsn_pattern, false) IS NOT TRUE
     OR p_evidence->>'primary_lsn' IS DISTINCT FROM v_proof->>'final_primary_lsn'
     OR (CASE
          WHEN p_evidence->>'replay_lsn' ~ v_lsn_pattern
           AND v_proof->>'final_primary_lsn' ~ v_lsn_pattern
          THEN (p_evidence->>'replay_lsn')::pg_lsn < (v_proof->>'final_primary_lsn')::pg_lsn
          ELSE true
        END) THEN
    PERFORM bar_local.raise_business('AUTHORITY_FENCED', 'Automatic promotion requires a matching host and storage fence proof and candidate replay through the final primary WAL position.');
  END IF;
  RETURN bar_local.service_failover_promote(p_epoch, p_evidence);
END;
$$;

REVOKE ALL ON FUNCTION bar_local.service_failover_promote_witness(bigint, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION bar_local.service_failover_promote_witness(bigint, jsonb) FROM bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.service_failover_promote_witness(bigint, jsonb) TO bar_local_runtime;

COMMIT;
