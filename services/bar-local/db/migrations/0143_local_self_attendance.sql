-- Permit a signed-in POS operator to manage only their own attendance.
-- Manager roster/list and delegated attendance commands keep their existing
-- staff.manage checks. Self actions require pos.view plus the same operator's
-- PIN approval, bound to the immutable operation envelope.

CREATE OR REPLACE FUNCTION bar_local.service_approval_candidates(
  p_token_hash text, p_device_id uuid, p_capability text, p_staff_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_data jsonb;
BEGIN
  v_ctx := bar_local.service_session(p_token_hash, p_device_id);
  IF p_capability IS NULL OR p_capability NOT IN ('pos.view','pos.discount','pos.void','pos.manage','pos.cashup',
    'inventory.approve','vouchers.manage','staff.manage','accounting.approve') THEN
    PERFORM bar_local.raise_business('APPROVAL_INVALID','This approval capability is not available.');
  END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO v_data FROM (
    SELECT s.id,s.display_name,s.role,s.capabilities,s.pin_hash,s.pin_salt,s.pin_iterations,s.status,s.locked_until
      FROM bar_local.staff s
     WHERE s.business_id=v_ctx.business_id AND s.status='active'
       AND (s.capabilities @> ARRAY[p_capability]
         OR (p_capability='pos.view' AND p_staff_id=v_ctx.staff_id AND s.id=v_ctx.staff_id))
       AND (s.locked_until IS NULL OR s.locked_until<=now())
       AND (p_staff_id IS NULL OR s.id=p_staff_id)
     ORDER BY s.id LIMIT 129
  ) x;
  RETURN v_data;
END;
$$;
ALTER FUNCTION bar_local.service_approval_candidates(text,uuid,text,uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_approval_candidates(text,uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_approval_candidates(text,uuid,text,uuid) TO bar_local_runtime;

CREATE FUNCTION bar_local.cmd_workforce_attendance_self_clock_in(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_staff bar_local.staff%ROWTYPE;
  v_shift bar_local.shifts%ROWTYPE;
  v_attendance bar_local.workforce_attendance%ROWTYPE;
  v_data jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.view');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    SELECT * INTO v_staff FROM bar_local.staff
     WHERE id=v_ctx.staff_id AND business_id=v_ctx.business_id AND status='active'
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('STAFF_INACTIVE','Only the signed-in active staff member can start attendance.');
    END IF;
    IF EXISTS (SELECT 1 FROM bar_local.workforce_attendance
      WHERE business_id=v_ctx.business_id AND staff_id=v_ctx.staff_id AND status='open') THEN
      PERFORM bar_local.raise_business('ATTENDANCE_ALREADY_OPEN','You already have an open attendance record. Refresh your My Shift page.');
    END IF;
    IF NULLIF(v_payload->>'trading_shift_id','') IS NOT NULL THEN
      SELECT * INTO v_shift FROM bar_local.shifts
       WHERE id=(v_payload->>'trading_shift_id')::uuid AND business_id=v_ctx.business_id
         AND outlet_id=v_ctx.outlet_id AND staff_id=v_ctx.staff_id AND status='open'
       FOR SHARE;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('SHIFT_SCOPE_MISMATCH','The open Till shift does not belong to your signed-in outlet session. Refresh before clocking in.');
      END IF;
    END IF;
    IF NULLIF(v_payload->>'approval_id','') IS NULL OR p_approval_hash IS NULL THEN
      PERFORM bar_local.raise_business('APPROVAL_REQUIRED','Enter your own Staff PIN to approve this attendance operation.');
    END IF;
    PERFORM bar_local.consume_drawer_approval((v_payload->>'approval_id')::uuid,p_approval_hash,'pos.view',
      v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id);
    INSERT INTO bar_local.workforce_attendance
      (business_id,outlet_id,staff_id,trading_shift_id,work_date,clock_in_operation_id)
    VALUES (v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,
      NULLIF(v_payload->>'trading_shift_id','')::uuid,bar_local.current_business_date(),
      (p_envelope->>'operation_id')::uuid)
    RETURNING * INTO v_attendance;
    v_data := bar_local.workforce_attendance_json(v_attendance.id);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'workforce.attendance.clocked_in',(p_envelope->>'operation_id')::uuid,NULL,v_data);
    v_data := bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,
      v_data,v_data,jsonb_build_array(jsonb_build_object('event_type','workforce.attendance.clocked_in','payload',v_data)),
      (v_data->>'work_date')::date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_data,'result',v_data);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

CREATE FUNCTION bar_local.cmd_workforce_attendance_self_clock_out(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_cash_model text;
  v_attendance bar_local.workforce_attendance%ROWTYPE;
  v_before jsonb;
  v_data jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.view');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    SELECT cash_model INTO v_cash_model FROM bar_local.outlets
     WHERE id=v_ctx.outlet_id AND business_id=v_ctx.business_id FOR SHARE;
    IF NOT FOUND OR COALESCE(v_cash_model,'') NOT IN ('shared_drawer','personal_bank') THEN
      PERFORM bar_local.raise_business('CASH_MODEL_UNKNOWN','The outlet cash model could not be verified. Ask a manager to complete the Till handover.');
    END IF;
    SELECT * INTO v_attendance FROM bar_local.workforce_attendance
     WHERE id=(v_payload->>'attendance_id')::uuid AND business_id=v_ctx.business_id
       AND outlet_id=v_ctx.outlet_id AND staff_id=v_ctx.staff_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('ATTENDANCE_NOT_FOUND','That open attendance record does not belong to you in this outlet. Refresh My Shift.');
    END IF;
    IF v_attendance.status<>'open' THEN
      PERFORM bar_local.raise_business('ATTENDANCE_STATE_CONFLICT','Your attendance is already closed. Refresh My Shift.');
    END IF;
    IF EXISTS (SELECT 1 FROM bar_local.shifts s
      WHERE s.business_id=v_ctx.business_id AND s.outlet_id=v_ctx.outlet_id
        AND s.staff_id=v_ctx.staff_id AND s.status='open') THEN
      PERFORM bar_local.raise_business('CASHUP_REQUIRED_FOR_CLOCK_OUT',
        'Close your open Till shift through My Cash-up or Staff shift close before clocking out.');
    END IF;
    IF EXISTS (SELECT 1 FROM bar_local.cashups c JOIN bar_local.shifts s ON s.id=c.shift_id
      WHERE s.business_id=v_ctx.business_id AND s.outlet_id=v_ctx.outlet_id AND s.staff_id=v_ctx.staff_id
        AND c.status='rejected') THEN
      PERFORM bar_local.raise_business('CASHUP_REQUIRED_FOR_CLOCK_OUT',
        'A manager returned a Till cash-up for correction. Correct and resubmit that handover before clocking out.');
    END IF;
    IF v_cash_model='personal_bank' AND EXISTS (
      SELECT 1 FROM bar_local.shifts s
       WHERE s.business_id=v_ctx.business_id AND s.outlet_id=v_ctx.outlet_id AND s.staff_id=v_ctx.staff_id
         AND s.status='closed'
         AND (s.id=v_attendance.trading_shift_id OR s.closed_at>=v_attendance.clocked_in_at)
         AND NOT EXISTS (SELECT 1 FROM bar_local.cashups c WHERE c.shift_id=s.id AND c.status IN ('submitted','approved'))
    ) THEN
      PERFORM bar_local.raise_business('CASHUP_REQUIRED_FOR_CLOCK_OUT',
        'A closed Till shift has no submitted cash-up. Complete My Cash-up before clocking out. A submitted cash-up may remain under manager review.');
    END IF;
    IF v_cash_model='shared_drawer' AND EXISTS (
      SELECT 1 FROM bar_local.shifts s
       WHERE s.business_id=v_ctx.business_id AND s.outlet_id=v_ctx.outlet_id AND s.staff_id=v_ctx.staff_id
         AND s.status='closed'
         AND (s.id=v_attendance.trading_shift_id OR s.closed_at>=v_attendance.clocked_in_at)
         AND NOT EXISTS (
           SELECT 1 FROM bar_local.operations o
            WHERE o.command='drawer.period.handover' AND o.status='committed'
              AND o.result->>'shift_id'=s.id::text
              AND o.result->>'attendance_id'=v_attendance.id::text
         )
    ) THEN
      PERFORM bar_local.raise_business('SHARED_DRAWER_HANDOVER_REQUIRED',
        'This shared-drawer Till shift has no confirmed atomic handover with attendance. Ask a manager to resolve the open attendance on the original Staff attendance page.');
    END IF;
    IF NULLIF(v_payload->>'approval_id','') IS NULL OR p_approval_hash IS NULL THEN
      PERFORM bar_local.raise_business('APPROVAL_REQUIRED','Enter your own Staff PIN to approve this attendance operation.');
    END IF;
    PERFORM bar_local.consume_drawer_approval((v_payload->>'approval_id')::uuid,p_approval_hash,'pos.view',
      v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id);
    v_before := bar_local.workforce_attendance_json(v_attendance.id);
    UPDATE bar_local.workforce_attendance SET status='closed',clocked_out_at=now(),
      clock_out_note=NULLIF(trim(v_payload->>'note'),''),clock_out_operation_id=(p_envelope->>'operation_id')::uuid
     WHERE id=v_attendance.id RETURNING * INTO v_attendance;
    v_data := bar_local.workforce_attendance_json(v_attendance.id);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'workforce.attendance.clocked_out',(p_envelope->>'operation_id')::uuid,v_before,v_data);
    v_data := bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,
      v_data,v_data,jsonb_build_array(jsonb_build_object('event_type','workforce.attendance.clocked_out','payload',v_data)),
      (v_data->>'work_date')::date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_data,'result',v_data);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

-- Retain manager-assisted clock-out, but apply the same cash-up and shared
-- handover fences. The separate Staff board must not bypass them.
CREATE OR REPLACE FUNCTION bar_local.cmd_workforce_clock_out(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_cash_model text;
  v_attendance bar_local.workforce_attendance%ROWTYPE;
  v_before jsonb;
  v_data jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'staff.manage');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    SELECT cash_model INTO v_cash_model FROM bar_local.outlets
     WHERE id=v_ctx.outlet_id AND business_id=v_ctx.business_id FOR SHARE;
    IF NOT FOUND OR COALESCE(v_cash_model,'') NOT IN ('shared_drawer','personal_bank') THEN
      PERFORM bar_local.raise_business('CASH_MODEL_UNKNOWN','The outlet cash model could not be verified. Resolve Till handover before clocking anyone out.');
    END IF;
    SELECT * INTO v_attendance FROM bar_local.workforce_attendance
     WHERE id=(v_payload->>'attendance_id')::uuid AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('ATTENDANCE_NOT_FOUND','The attendance record could not be found in this outlet.');
    END IF;
    IF v_attendance.status<>'open' THEN
      PERFORM bar_local.raise_business('ATTENDANCE_STATE_CONFLICT','The attendance record is already closed.');
    END IF;
    IF EXISTS (SELECT 1 FROM bar_local.shifts s WHERE s.business_id=v_ctx.business_id
      AND s.outlet_id=v_ctx.outlet_id AND s.staff_id=v_attendance.staff_id AND s.status='open') THEN
      PERFORM bar_local.raise_business('CASHUP_REQUIRED_FOR_CLOCK_OUT',
        'This operator still has an open Till shift. Complete My Cash-up or the atomic Staff shift close before clocking out.');
    END IF;
    IF EXISTS (SELECT 1 FROM bar_local.cashups c JOIN bar_local.shifts s ON s.id=c.shift_id
      WHERE s.business_id=v_ctx.business_id AND s.outlet_id=v_ctx.outlet_id
        AND s.staff_id=v_attendance.staff_id AND c.status='rejected') THEN
      PERFORM bar_local.raise_business('CASHUP_REQUIRED_FOR_CLOCK_OUT',
        'A manager returned this Till cash-up for correction. Correct and resubmit it before clocking out.');
    END IF;
    IF v_cash_model='personal_bank' AND EXISTS (
      SELECT 1 FROM bar_local.shifts s WHERE s.business_id=v_ctx.business_id AND s.outlet_id=v_ctx.outlet_id
        AND s.staff_id=v_attendance.staff_id AND s.status='closed'
        AND (s.id=v_attendance.trading_shift_id OR s.closed_at>=v_attendance.clocked_in_at)
        AND NOT EXISTS (SELECT 1 FROM bar_local.cashups c WHERE c.shift_id=s.id AND c.status IN ('submitted','approved'))
    ) THEN
      PERFORM bar_local.raise_business('CASHUP_REQUIRED_FOR_CLOCK_OUT',
        'A closed Till shift has no submitted cash-up. Complete My Cash-up before clocking out. A submitted cash-up may remain under manager review.');
    END IF;
    IF v_cash_model='shared_drawer' AND EXISTS (
      SELECT 1 FROM bar_local.shifts s WHERE s.business_id=v_ctx.business_id AND s.outlet_id=v_ctx.outlet_id
        AND s.staff_id=v_attendance.staff_id AND s.status='closed'
        AND (s.id=v_attendance.trading_shift_id OR s.closed_at>=v_attendance.clocked_in_at)
        AND NOT EXISTS (SELECT 1 FROM bar_local.operations o WHERE o.command='drawer.period.handover'
          AND o.status='committed' AND o.result->>'shift_id'=s.id::text
          AND o.result->>'attendance_id'=v_attendance.id::text)
    ) THEN
      PERFORM bar_local.raise_business('SHARED_DRAWER_HANDOVER_REQUIRED',
        'This shared-drawer Till shift has no confirmed atomic handover with attendance. Resolve it on Staff shift close before clocking out.');
    END IF;
    IF NULLIF(v_payload->>'approval_id','') IS NULL OR p_approval_hash IS NULL THEN
      PERFORM bar_local.raise_business('APPROVAL_REQUIRED','The staff member’s PIN approval is required before clocking out.');
    END IF;
    PERFORM bar_local.consume_drawer_approval((v_payload->>'approval_id')::uuid,p_approval_hash,'staff.manage',
      v_ctx.business_id,v_ctx.outlet_id,v_attendance.staff_id);
    v_before:=bar_local.workforce_attendance_json(v_attendance.id);
    UPDATE bar_local.workforce_attendance SET status='closed',clocked_out_at=now(),
      clock_out_note=NULLIF(trim(v_payload->>'note'),''),clock_out_operation_id=(p_envelope->>'operation_id')::uuid
     WHERE id=v_attendance.id RETURNING * INTO v_attendance;
    v_data:=bar_local.workforce_attendance_json(v_attendance.id);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'workforce.attendance.clocked_out',(p_envelope->>'operation_id')::uuid,v_before,v_data);
    v_data:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_data,v_data,
      jsonb_build_array(jsonb_build_object('event_type','workforce.attendance.clocked_out','payload',v_data)),
      (v_data->>'work_date')::date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_data,'result',v_data);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_workforce_attendance_self_clock_in(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_workforce_attendance_self_clock_out(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_workforce_attendance_self_clock_in(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_workforce_attendance_self_clock_out(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_workforce_attendance_self_clock_in(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
ALTER FUNCTION bar_local.cmd_workforce_attendance_self_clock_out(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_workforce_attendance_self_clock_in(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
REVOKE ALL ON FUNCTION bar_local.cmd_workforce_attendance_self_clock_out(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_workforce_attendance_self_clock_in(text,uuid,jsonb,text,text) TO bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_workforce_attendance_self_clock_out(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES
  ('cmd_workforce_attendance_self_clock_in'),('cmd_workforce_attendance_self_clock_out')
ON CONFLICT DO NOTHING;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_self_attendance;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_self_attendance(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_data jsonb;
  v_watermark bigint;
BEGIN
  IF p_query<>'workforce.attendance.self' THEN
    RETURN bar_local.query_dispatch_before_self_attendance(
      p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  v_ctx:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.view');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  IF p_filters IS NOT NULL AND p_filters<>'{}'::jsonb THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Self attendance does not accept a caller-selected staff or outlet filter.');
  END IF;
  SELECT COALESCE(jsonb_agg(bar_local.workforce_attendance_json(a.id) ORDER BY a.clocked_in_at,a.id),'[]'::jsonb)
    INTO v_data FROM bar_local.workforce_attendance a
   WHERE a.business_id=v_ctx.business_id AND a.outlet_id=v_ctx.outlet_id
     AND a.staff_id=v_ctx.staff_id AND a.status='open';
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  RETURN jsonb_build_object('data',v_data,'pagination',jsonb_build_object('next_cursor',NULL,'has_more',false),
    'snapshot_watermark',COALESCE(v_watermark,0),'scope',jsonb_build_object('business_id',v_ctx.business_id,
      'outlet_id',v_ctx.outlet_id,'actor_staff_id',v_ctx.staff_id,'role',v_ctx.role,'device_id',v_ctx.device_id),
    'as_of',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'complete',true,'unavailable','[]'::jsonb);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) SECURITY DEFINER;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
