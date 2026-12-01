-- Fail-closed Bar failover transaction and promotion contracts.
-- Scope: the dedicated local Bar database only.

BEGIN;

-- A shared row lock is held until the caller's transaction ends. The fence
-- updater takes an exclusive row lock, so it cannot return until every command
-- admitted before the fence has committed or rolled back. New commands wait,
-- then observe the committed fenced state.
CREATE OR REPLACE FUNCTION bar_local.authority_fenced()
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_fenced boolean;
BEGIN
  SELECT fenced INTO v_fenced
    FROM bar_local.failover_state
   WHERE singleton
   FOR SHARE;
  IF NOT FOUND THEN
    RETURN true;
  END IF;
  RETURN v_fenced;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.authority_fenced() FROM PUBLIC;
REVOKE ALL ON FUNCTION bar_local.authority_fenced() FROM bar_local_runtime;

-- Every financial/inventory command allocates its durable sequence here.
-- Preserve a true candidate remote-apply setting instead of downgrading each
-- operation to flush-only `on`; single-host mode retains durable local flush.
CREATE OR REPLACE FUNCTION bar_local.allocate_sequence(p_allocate_receipt boolean DEFAULT false)
RETURNS TABLE (commit_sequence bigint, receipt_sequence bigint) LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE
  v_sync_names text;
BEGIN
  IF pg_is_in_recovery() OR current_setting('transaction_read_only') = 'on'
     OR current_setting('fsync') <> 'on' OR current_setting('full_page_writes') <> 'on' THEN
    PERFORM bar_local.raise_business('SERVICE_UNAVAILABLE', 'Durable local writes are unavailable. Keep the original operation and contact the owner.');
  END IF;
  IF bar_local.authority_fenced() THEN
    PERFORM bar_local.raise_business('AUTHORITY_FENCED', 'This local authority copy is fenced after a failover event. Trading stays stopped until the verified recovery procedure is complete.');
  END IF;
  v_sync_names := current_setting('synchronous_standby_names');
  PERFORM set_config(
    'synchronous_commit',
    CASE WHEN NULLIF(btrim(v_sync_names), '') IS NULL THEN 'on' ELSE 'remote_apply' END,
    true
  );
  UPDATE bar_local.authority_counter
     SET commit_sequence = commit_sequence + 1,
         receipt_sequence = receipt_sequence + CASE WHEN p_allocate_receipt THEN 1 ELSE 0 END,
         updated_at = now()
   WHERE singleton
  RETURNING authority_counter.commit_sequence, authority_counter.receipt_sequence
       INTO commit_sequence, receipt_sequence;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('AUTHORITY_NOT_COMMISSIONED', 'The local authority counter is missing.');
  END IF;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.allocate_sequence(boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION bar_local.allocate_sequence(boolean) FROM bar_local_runtime;

-- The automatic controller calls this narrow wrapper only after its configured
-- external fencer independently verifies host power-off and storage revocation.
-- SQL validates the signed-proof envelope and binds it to the exact next epoch.
-- It deliberately cannot replace provider-specific signature verification.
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
     OR NULLIF(v_proof->>'completed_at', '') IS NULL THEN
    PERFORM bar_local.raise_business('AUTHORITY_FENCED', 'Automatic promotion requires a matching host and storage fencing proof for the exact next authority epoch.');
  END IF;
  RETURN bar_local.service_failover_promote(p_epoch, p_evidence);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.service_failover_promote_witness(bigint, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION bar_local.service_failover_promote_witness(bigint, jsonb) FROM bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.service_failover_promote_witness(bigint, jsonb) TO bar_local_runtime;

-- Remove the automatic runtime's direct promotion bypass. Planned replacement
-- still uses the privileged administrative path and its existing source-fence
-- checks; automatic promotion must use the proof-bearing wrapper above.
REVOKE ALL ON FUNCTION bar_local.service_failover_promote(bigint, jsonb) FROM bar_local_runtime;
DELETE FROM bar_local.runtime_function_allowlist WHERE function_name = 'service_failover_promote';
INSERT INTO bar_local.runtime_function_allowlist (function_name)
VALUES ('service_failover_promote_witness')
ON CONFLICT (function_name) DO NOTHING;

COMMIT;
