-- Offline candidate activation is a separate, proof-consuming path from the
-- automatic witness promotion contract. The local service must verify the
-- configured provider's Ed25519 signature before calling this function.
BEGIN;

CREATE TABLE IF NOT EXISTS bar_local.recovery_replacement_proofs (
  proof_id uuid PRIMARY KEY,
  candidate_id uuid NOT NULL UNIQUE,
  business_id uuid NOT NULL,
  authority_id uuid NOT NULL,
  previous_authority_epoch bigint NOT NULL,
  promoted_authority_epoch bigint NOT NULL,
  provider_id text NOT NULL,
  proof_sha256 text NOT NULL CHECK (proof_sha256 ~ '^[0-9a-f]{64}$'),
  inventory_sha256 text NOT NULL CHECK (inventory_sha256 ~ '^[0-9a-f]{64}$'),
  restore_report_sha256 text NOT NULL CHECK (restore_report_sha256 ~ '^[0-9a-f]{64}$'),
  evidence jsonb NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT now(),
  CHECK (promoted_authority_epoch = previous_authority_epoch + 1)
);
REVOKE ALL ON bar_local.recovery_replacement_proofs FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.service_failover_promote_offline_candidate(
  p_candidate_id uuid,
  p_candidate_instance_id text,
  p_candidate_system_identifier text,
  p_previous_epoch bigint,
  p_evidence jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_authority bar_local.authority%ROWTYPE;
  v_state bar_local.failover_state%ROWTYPE;
  v_proof jsonb;
  v_proof_id uuid;
  v_provider_id text;
  v_proof_sha256 text;
  v_inventory_sha256 text;
  v_report_sha256 text;
  v_next_epoch bigint;
  v_existing bar_local.recovery_replacement_proofs%ROWTYPE;
  v_outlet uuid;
BEGIN
  IF p_candidate_id IS NULL OR p_candidate_instance_id IS NULL OR p_candidate_instance_id !~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{2,126}$'
     OR p_candidate_system_identifier IS NULL OR p_candidate_system_identifier !~ '^\d{1,30}$'
     OR p_previous_epoch IS NULL OR p_previous_epoch <= 0
     OR jsonb_typeof(p_evidence) IS DISTINCT FROM 'object'
     OR p_evidence->>'method' IS DISTINCT FROM 'offline_candidate_restore'
     OR p_evidence->>'provider_signature_verified' IS DISTINCT FROM 'true'
     OR p_evidence->>'candidate_id' IS DISTINCT FROM p_candidate_id::text
     OR p_evidence->>'candidate_instance_id' IS DISTINCT FROM p_candidate_instance_id
     OR p_evidence->>'candidate_system_identifier' IS DISTINCT FROM p_candidate_system_identifier
     OR COALESCE(p_evidence->>'external_assets' NOT IN ('complete', 'database_embedded_only'), true)
     OR p_evidence->>'device_journals' IS DISTINCT FROM 'reconciled'
     OR p_evidence->>'pending_operations' IS DISTINCT FROM 'reconciled'
     OR COALESCE((p_evidence->>'restore_verified')::boolean, false) IS NOT TRUE
     OR COALESCE((p_evidence->>'candidate_readonly_identity_verified')::boolean, false) IS NOT TRUE THEN
    PERFORM bar_local.raise_business('AUTHORITY_FENCED', 'Offline replacement requires verified candidate identity, complete recovery coverage, reconciled device work and provider-signed old-host/storage fencing evidence.');
  END IF;
  v_proof := p_evidence->'old_primary_fence_proof';
  BEGIN
    v_proof_id := (v_proof->>'proof_id')::uuid;
  EXCEPTION WHEN others THEN
    v_proof_id := NULL;
  END;
  v_provider_id := v_proof->>'provider_id';
  v_proof_sha256 := p_evidence->>'provider_proof_sha256';
  v_inventory_sha256 := p_evidence->>'inventory_sha256';
  v_report_sha256 := p_evidence->>'restore_report_sha256';
  IF jsonb_typeof(v_proof) IS DISTINCT FROM 'object'
     OR v_proof_id IS NULL OR NULLIF(v_provider_id, '') IS NULL
     OR v_proof->>'proof_type' IS DISTINCT FROM 'old_host_power_and_storage_fenced'
     OR v_proof->>'authority_id' IS DISTINCT FROM (SELECT authority_id::text FROM bar_local.authority WHERE singleton)
     OR v_proof->>'business_id' IS DISTINCT FROM (SELECT business_id::text FROM bar_local.authority WHERE singleton)
     OR COALESCE((v_proof->>'previous_authority_epoch')::bigint, -1) <> p_previous_epoch
     OR COALESCE((v_proof->>'next_authority_epoch')::bigint, -1) <> p_previous_epoch + 1
     OR v_proof->>'candidate_id' IS DISTINCT FROM p_candidate_id::text
     OR v_proof->>'candidate_instance_id' IS DISTINCT FROM p_candidate_instance_id
     OR v_proof->>'candidate_system_identifier' IS DISTINCT FROM p_candidate_system_identifier
     OR v_proof->>'old_instance_id' IS NOT DISTINCT FROM p_candidate_instance_id
     OR NULLIF(v_proof->>'old_process_id', '') IS NULL
     OR COALESCE((v_proof->>'old_host_powered_off')::boolean, false) IS NOT TRUE
     OR COALESCE((v_proof->>'old_storage_write_access_revoked')::boolean, false) IS NOT TRUE
     OR NULLIF(v_proof->>'signature', '') IS NULL
     OR NULLIF(v_proof->>'completed_at', '') IS NULL
     OR v_proof_sha256 IS NULL OR v_proof_sha256 !~ '^[0-9a-f]{64}$'
     OR v_inventory_sha256 IS NULL OR v_inventory_sha256 !~ '^[0-9a-f]{64}$'
     OR v_report_sha256 IS NULL OR v_report_sha256 !~ '^[0-9a-f]{64}$' THEN
    PERFORM bar_local.raise_business('AUTHORITY_FENCED', 'The signed provider proof does not bind to this candidate, Bar authority and exact next epoch.');
  END IF;

  SELECT * INTO v_authority FROM bar_local.authority WHERE singleton FOR UPDATE;
  IF NOT FOUND THEN PERFORM bar_local.raise_business('AUTHORITY_NOT_COMMISSIONED', 'The restored Bar authority is unavailable.'); END IF;
  SELECT * INTO v_state FROM bar_local.failover_state WHERE singleton FOR UPDATE;
  IF NOT FOUND THEN PERFORM bar_local.raise_business('AUTHORITY_NOT_COMMISSIONED', 'The restored failover state is unavailable.'); END IF;

  SELECT * INTO v_existing FROM bar_local.recovery_replacement_proofs WHERE proof_id = v_proof_id;
  IF FOUND THEN
    IF v_existing.candidate_id = p_candidate_id AND v_existing.authority_id = v_authority.authority_id
       AND v_existing.promoted_authority_epoch = v_authority.authority_epoch
       AND v_existing.proof_sha256 = v_proof_sha256 THEN
      RETURN jsonb_build_object('promoted', true, 'replayed', true, 'authority_epoch', v_existing.promoted_authority_epoch, 'candidate_id', p_candidate_id);
    END IF;
    PERFORM bar_local.raise_business('IDEMPOTENCY_CONFLICT', 'This provider proof was already consumed for a different candidate or authority transition.');
  END IF;
  IF v_authority.authority_id::text IS DISTINCT FROM v_proof->>'authority_id'
     OR v_authority.business_id::text IS DISTINCT FROM v_proof->>'business_id'
     OR v_authority.authority_epoch <> p_previous_epoch THEN
    PERFORM bar_local.raise_business('WRONG_AUTHORITY_EPOCH', 'The restored Bar authority no longer matches the signed proof source epoch.');
  END IF;
  v_next_epoch := v_authority.authority_epoch + 1;
  IF COALESCE((v_proof->>'next_authority_epoch')::bigint, -1) <> v_next_epoch THEN
    PERFORM bar_local.raise_business('WRONG_AUTHORITY_EPOCH', 'Replacement promotion must advance the authority by exactly one epoch.');
  END IF;

  -- This row update drains in-flight commands through the existing shared
  -- authority fence. The same transaction advances the epoch and revokes
  -- every old session before clearing the fence.
  UPDATE bar_local.failover_state
     SET fenced = true, fence_epoch = GREATEST(fence_epoch, p_previous_epoch),
         fence_reason = 'OFFLINE_REPLACEMENT_PROMOTION', updated_at = now()
   WHERE singleton;
  INSERT INTO bar_local.recovery_replacement_proofs (
    proof_id, candidate_id, business_id, authority_id, previous_authority_epoch,
    promoted_authority_epoch, provider_id, proof_sha256, inventory_sha256,
    restore_report_sha256, evidence
  ) VALUES (
    v_proof_id, p_candidate_id, v_authority.business_id, v_authority.authority_id,
    p_previous_epoch, v_next_epoch, v_provider_id, v_proof_sha256,
    v_inventory_sha256, v_report_sha256, p_evidence
  );
  UPDATE bar_local.authority SET authority_epoch = v_next_epoch WHERE singleton;
  UPDATE bar_local.sessions SET revoked_at = now() WHERE revoked_at IS NULL;
  UPDATE bar_local.failover_state
     SET fenced = false, fence_epoch = v_next_epoch, fence_reason = NULL,
         fenced_at = NULL, promoted_epoch = v_next_epoch, promoted_at = now(), updated_at = now()
   WHERE singleton;
  SELECT id INTO v_outlet FROM bar_local.outlets
   WHERE business_id = v_authority.business_id ORDER BY created_at LIMIT 1;
  INSERT INTO bar_local.audit_log (business_id, outlet_id, action, after)
  VALUES (v_authority.business_id, COALESCE(v_outlet, v_authority.business_id),
    'failover.offline_candidate_promoted',
    jsonb_build_object('authority_epoch', v_next_epoch, 'candidate_id', p_candidate_id,
      'provider_id', v_provider_id, 'provider_proof_id', v_proof_id,
      'inventory_sha256', v_inventory_sha256, 'restore_report_sha256', v_report_sha256));

  RETURN jsonb_build_object('promoted', true, 'replayed', false, 'authority_epoch', v_next_epoch,
    'candidate_id', p_candidate_id, 'promoted_at', now());
END;
$$;
ALTER FUNCTION bar_local.service_failover_promote_offline_candidate(uuid,text,text,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_failover_promote_offline_candidate(uuid,text,text,bigint,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_failover_promote_offline_candidate(uuid,text,text,bigint,jsonb) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist (function_name)
VALUES ('service_failover_promote_offline_candidate') ON CONFLICT DO NOTHING;

COMMIT;
