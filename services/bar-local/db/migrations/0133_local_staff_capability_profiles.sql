-- Extend the original local Staff profile update with an audited capability
-- subset. A profile may only lose permissions from its role template; this
-- command can never grant a capability that the role does not declare.

CREATE OR REPLACE FUNCTION bar_local.cmd_staff_update(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text,
  p_approval_hash text DEFAULT NULL, p_secret jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  claim record;
  seq record;
  p jsonb := p_envelope->'payload';
  op uuid := (p_envelope->>'operation_id')::uuid;
  target bar_local.staff%ROWTYPE;
  reviewer uuid;
  role_caps text[];
  new_caps text[];
  pin_changed boolean := p_secret IS NOT NULL;
  before_state jsonb;
  result jsonb;
  code text;
  message text;
  err jsonb;
BEGIN
  c := bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'staff.manage');
  SELECT * INTO claim FROM bar_local.claim_operation(c,p_envelope,p_payload_hash);
  IF claim.replayed THEN
    IF claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',claim.receipt,'result',claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',claim.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  BEGIN
    IF COALESCE(p->>'reason','') !~ '\S' OR length(btrim(p->>'reason')) NOT BETWEEN 8 AND 500 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Give a reason of 8 to 500 characters for this local staff change.');
    END IF;
    IF p_secret IS NOT NULL AND (COALESCE(p_secret->>'pin_hash','') !~ '^[0-9a-f]{64}$'
        OR COALESCE(p_secret->>'pin_salt','') !~ '^[0-9a-f]{32}$'
        OR COALESCE(p_secret->>'pin_iterations','') !~ '^[0-9]+$'
        OR (p_secret->>'pin_iterations')::integer NOT BETWEEN 100000 AND 1000000) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','The local PIN verifier is invalid. No staff change was applied.');
    END IF;

    role_caps := CASE p->>'role'
      WHEN 'manager' THEN ARRAY['pos.view','pos.manage','pos.void','pos.discount','pos.cashup','pos.reports','pos.menu_manage','inventory.view','inventory.manage','inventory.approve','customers.manage','vouchers.manage','staff.manage','accounting.read','accounting.manage','export.manage']
      WHEN 'cashier' THEN ARRAY['pos.view','pos.manage','pos.reports','inventory.view','customers.manage']
      ELSE ARRAY[]::text[] END;
    IF p ? 'capabilities' THEN
      IF jsonb_typeof(p->'capabilities') <> 'array' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','The local permission selection is invalid. No staff change was applied.');
      END IF;
      IF jsonb_array_length(p->'capabilities') > 40 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','The local permission selection is invalid. No staff change was applied.');
      END IF;
      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(p->'capabilities') AS selected(capability)
        WHERE NOT (selected.capability = ANY(role_caps))
      ) OR NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(p->'capabilities') AS selected(capability)
        WHERE selected.capability='pos.view'
      ) OR (SELECT count(*) <> count(DISTINCT selected.capability)
              FROM jsonb_array_elements_text(p->'capabilities') AS selected(capability)) THEN
        PERFORM bar_local.raise_business('CAPABILITY_DENIED','A staff profile must retain View POS and can only receive unique permissions included in its role template.');
      END IF;
      SELECT COALESCE(array_agg(selected.capability ORDER BY selected.capability),ARRAY[]::text[])
        INTO new_caps FROM jsonb_array_elements_text(p->'capabilities') AS selected(capability);
    ELSE
      SELECT COALESCE(array_agg(capability ORDER BY capability),ARRAY[]::text[])
        INTO new_caps FROM unnest(role_caps) capability;
    END IF;

    SELECT * INTO target FROM bar_local.staff
     WHERE id=(p->>'staff_id')::uuid AND business_id=c.business_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('STAFF_NOT_FOUND','The staff identity was not found in this business.');
    END IF;
    IF target.id=c.staff_id THEN
      PERFORM bar_local.raise_business('MAKER_CHECKER_VIOLATION','Use a different staff member to approve changes to your account.');
    END IF;
    IF target.role NOT IN ('manager','cashier') THEN
      PERFORM bar_local.raise_business('CAPABILITY_DENIED','Owner, stock and finance identities cannot be changed through this local staff workflow.');
    END IF;
    IF c.role <> 'owner' AND (target.role='manager' OR p->>'role'='manager') THEN
      PERFORM bar_local.raise_business('CAPABILITY_DENIED','Only an owner can edit a manager account or assign the manager role.');
    END IF;
    IF target.version <> (p->>'expected_version')::integer THEN
      PERFORM bar_local.raise_business('STAFF_VERSION_CONFLICT','This staff profile changed. Refresh the Staff page and review it before saving again.');
    END IF;
    before_state:=jsonb_build_object('staff_id',target.id,'display_name',target.display_name,
      'role',target.role,'capabilities',to_jsonb(target.capabilities),'version',target.version,'pin_set',target.pin_hash IS NOT NULL);
    SELECT approved_by INTO reviewer FROM bar_local.approvals WHERE id=(p->>'approval_id')::uuid;
    IF reviewer IS NULL OR reviewer=target.id THEN
      PERFORM bar_local.raise_business('INDEPENDENT_APPROVAL_REQUIRED','A different authorised staff member must approve this change; the target cannot approve their own profile or PIN reset.');
    END IF;
    PERFORM bar_local.consume_approval((p->>'approval_id')::uuid,p_approval_hash,'staff.manage',
      c.business_id,c.outlet_id,c.staff_id);
    UPDATE bar_local.staff
       SET display_name=p->>'display_name',role=p->>'role',capabilities=new_caps,
           pin_hash=CASE WHEN pin_changed THEN p_secret->>'pin_hash' ELSE pin_hash END,
           pin_salt=CASE WHEN pin_changed THEN p_secret->>'pin_salt' ELSE pin_salt END,
           pin_iterations=CASE WHEN pin_changed THEN (p_secret->>'pin_iterations')::integer ELSE pin_iterations END,
           version=version+1,updated_at=now()
     WHERE id=target.id AND business_id=c.business_id
     RETURNING * INTO target;
    UPDATE bar_local.sessions SET revoked_at=now()
     WHERE staff_id=target.id AND revoked_at IS NULL;
    result:=jsonb_build_object('staff_id',target.id,'display_name',target.display_name,'role',target.role,
      'capabilities',to_jsonb(target.capabilities),'version',target.version,'pin_changed',pin_changed,
      'approved_by',reviewer,'reason',btrim(p->>'reason'));
    PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,
      'staff.profile.updated',op,before_state,result);
    result:=bar_local.finish_committed(op,seq.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type','staff.profile.updated','payload',result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',result,'result',result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
    err:=bar_local.record_refusal(op,code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_staff_update(text,uuid,jsonb,text,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_staff_update(text,uuid,jsonb,text,text,jsonb) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_staff_update(text,uuid,jsonb,text,text,jsonb) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
  VALUES ('cmd_staff_update') ON CONFLICT DO NOTHING;
