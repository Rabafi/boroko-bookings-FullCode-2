-- Fix: 0132 called jsonb_object_length(), which PostgreSQL does not have.
-- The function only failed at execution time (PL/pgSQL resolves nested calls
-- when the branch runs), so the self-service PIN change always ended in a raw
-- 42883 database error. Count the object keys with the existing set-returning
-- function instead. No behavior or guard changes.

CREATE OR REPLACE FUNCTION bar_local.cmd_staff_pin_change_own(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text,
  p_approval_hash text DEFAULT NULL, p_secret jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  claim record;
  seq record;
  target bar_local.staff%ROWTYPE;
  before_state jsonb;
  result jsonb;
  code text;
  message text;
  err jsonb;
BEGIN
  c := bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'pos.view');
  SELECT * INTO claim FROM bar_local.claim_operation(c,p_envelope,p_payload_hash);
  IF claim.replayed THEN
    IF claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',claim.receipt,'result',claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',claim.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  BEGIN
    IF jsonb_typeof(p_envelope->'payload') <> 'object'
      OR p_envelope->'payload' <> '{}'::jsonb
      OR jsonb_typeof(p_secret) <> 'object'
      OR (CASE WHEN jsonb_typeof(p_secret) = 'object' THEN (SELECT count(*) FROM jsonb_object_keys(p_secret)) ELSE -1 END) <> 6
      OR NOT (p_secret ?& ARRAY['expected_pin_hash','expected_pin_salt','expected_pin_iterations','new_pin_hash','new_pin_salt','new_pin_iterations'])
      OR COALESCE(p_secret->>'expected_pin_hash','') !~ '^[0-9a-f]{64}$'
      OR COALESCE(p_secret->>'expected_pin_salt','') !~ '^[0-9a-f]{32}$'
      OR (CASE WHEN COALESCE(p_secret->>'expected_pin_iterations','') ~ '^[0-9]{6,7}$'
           THEN (p_secret->>'expected_pin_iterations')::integer ELSE -1 END) NOT BETWEEN 100000 AND 2000000
      OR COALESCE(p_secret->>'new_pin_hash','') !~ '^[0-9a-f]{64}$'
      OR COALESCE(p_secret->>'new_pin_salt','') !~ '^[0-9a-f]{32}$'
      OR (CASE WHEN COALESCE(p_secret->>'new_pin_iterations','') ~ '^[0-9]{6,7}$'
           THEN (p_secret->>'new_pin_iterations')::integer ELSE -1 END) NOT BETWEEN 100000 AND 2000000 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','The local PIN verifier is invalid. No staff access was changed.');
    END IF;
    SELECT * INTO target FROM bar_local.staff
     WHERE id=c.staff_id AND business_id=c.business_id FOR UPDATE;
    IF NOT FOUND OR target.status <> 'active' THEN
      PERFORM bar_local.raise_business('STAFF_INACTIVE','This staff identity is no longer active.');
    END IF;
    IF target.pin_hash IS DISTINCT FROM p_secret->>'expected_pin_hash'
      OR target.pin_salt IS DISTINCT FROM p_secret->>'expected_pin_salt'
      OR target.pin_iterations IS DISTINCT FROM (p_secret->>'expected_pin_iterations')::integer THEN
      PERFORM bar_local.raise_business('STAFF_VERSION_CONFLICT','This PIN changed after verification. Sign in again and retry with the current PIN.');
    END IF;
    before_state:=jsonb_build_object('staff_id',target.id,'version',target.version,'pin_set',target.pin_hash IS NOT NULL);
    UPDATE bar_local.staff
       SET pin_hash=p_secret->>'new_pin_hash',pin_salt=p_secret->>'new_pin_salt',
           pin_iterations=(p_secret->>'new_pin_iterations')::integer,version=version+1,updated_at=now()
     WHERE id=target.id AND business_id=c.business_id
     RETURNING * INTO target;
    UPDATE bar_local.sessions SET revoked_at=now()
     WHERE staff_id=target.id AND id<>c.session_id AND revoked_at IS NULL;
    result:=jsonb_build_object('staff_id',target.id,'version',target.version,'pin_changed',true);
    PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,
      'staff.pin.changed', (p_envelope->>'operation_id')::uuid, before_state, result);
    result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,seq.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type','staff.pin.changed','payload',result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',result,'result',result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
    err:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_staff_pin_change_own(text,uuid,jsonb,text,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_staff_pin_change_own(text,uuid,jsonb,text,text,jsonb) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_staff_pin_change_own(text,uuid,jsonb,text,text,jsonb) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
  VALUES ('cmd_staff_pin_change_own') ON CONFLICT DO NOTHING;
