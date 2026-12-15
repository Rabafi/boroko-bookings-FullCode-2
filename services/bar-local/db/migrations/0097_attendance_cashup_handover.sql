-- Clock out only the exact approved staff attendance while closing and submitting its Till count.
CREATE OR REPLACE FUNCTION bar_local.cmd_cashup_delegated_handover(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_shift bar_local.shifts%ROWTYPE;
  v_cashup bar_local.cashups%ROWTYPE;
  v_attendance bar_local.workforce_attendance%ROWTYPE;
  v_attendance_before jsonb;
  v_expected numeric(14,2);
  v_counted numeric(14,2);
  v_before jsonb;
  v_financial jsonb;
  v_result jsonb;
  v_events jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.cashup');
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'staff.manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF COALESCE(v_payload->>'counted_cash','') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
      OR COALESCE(v_payload->>'expected_shift_version','') !~ '^[1-9][0-9]{0,8}$'
      OR length(COALESCE(v_payload->>'notes',''))>2000 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter a non-negative physical cash count with up to two decimal places and refresh the shift before submitting.');
    END IF;
    v_counted:=(v_payload->>'counted_cash')::numeric;
    SELECT * INTO v_shift FROM bar_local.shifts WHERE id=(v_payload->>'shift_id')::uuid FOR UPDATE;
    IF NOT FOUND OR v_shift.business_id<>v_ctx.business_id OR v_shift.outlet_id<>v_ctx.outlet_id THEN
      PERFORM bar_local.raise_business('SHIFT_REQUIRED','The shift could not be found in this outlet.');
    END IF;
    IF v_shift.staff_id=v_ctx.staff_id OR v_shift.status<>'open' THEN
      PERFORM bar_local.raise_business('SHIFT_SCOPE_MISMATCH','Select another operator’s currently open shift.');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM bar_local.approvals WHERE id=(v_payload->>'approval_id')::uuid AND approved_by=v_shift.staff_id) THEN
      PERFORM bar_local.raise_business('APPROVAL_INVALID','The operator who owns this shift must enter their own PIN for this exact count.');
    END IF;
    IF v_shift.version<>(v_payload->>'expected_shift_version')::integer THEN
      PERFORM bar_local.raise_business('SHIFT_VERSION_CONFLICT','This shift changed. Refresh its current state before submitting another cash-up.');
    END IF;
    IF NULLIF(v_payload->>'attendance_id','') IS NOT NULL THEN
      PERFORM bar_local.assert_feature('bar_accounting_workforce');
      SELECT * INTO v_attendance FROM bar_local.workforce_attendance
        WHERE id=(v_payload->>'attendance_id')::uuid AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
          AND staff_id=v_shift.staff_id AND (trading_shift_id IS NULL OR trading_shift_id=v_shift.id) FOR UPDATE;
      IF NOT FOUND OR v_attendance.status<>'open' THEN
        PERFORM bar_local.raise_business('ATTENDANCE_STATE_CONFLICT','The selected attendance period changed or does not belong to this staff member and shift. Refresh before retrying a new count.');
      END IF;
      v_attendance_before:=bar_local.workforce_attendance_json(v_attendance.id);
    END IF;
    SELECT * INTO v_cashup FROM bar_local.cashups WHERE shift_id=v_shift.id FOR UPDATE;
    IF FOUND AND v_cashup.status<>'rejected' THEN
      PERFORM bar_local.raise_business('CASHUP_ALREADY_REVIEWED','This cash-up is already submitted or approved. Refresh and recover the original handover.');
    END IF;
    IF v_shift.status='open' AND EXISTS(SELECT 1 FROM bar_local.tabs WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
      AND owner_staff_id=v_shift.staff_id AND status='open') THEN
      PERFORM bar_local.raise_business('TAB_NOT_OPEN','Settle or transfer your open tabs before handing over the shift.');
    END IF;
    PERFORM bar_local.consume_approval((v_payload->>'approval_id')::uuid,p_approval_hash,'pos.cashup',v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id);
    v_expected:=bar_local.expected_shift_cash(v_shift.id);
    v_before:=jsonb_build_object('shift_status',v_shift.status,'shift_version',v_shift.version,
      'cashup',CASE WHEN v_cashup.id IS NULL THEN NULL ELSE jsonb_build_object('cashup_id',v_cashup.id,
        'status',v_cashup.status,'counted_cash',v_cashup.counted_cash,'expected_cash',v_cashup.expected_cash,
        'variance',v_cashup.variance,'notes',v_cashup.notes,'reviewed_by',v_cashup.reviewed_by,
        'decision_reason',v_cashup.decision_reason,'operation_id',v_cashup.operation_id) END);
    UPDATE bar_local.shifts SET status='closed',closed_at=COALESCE(closed_at,now()),
      counted_cash=v_counted,expected_cash=v_expected,version=version+1 WHERE id=v_shift.id;
    IF v_cashup.id IS NULL THEN
      INSERT INTO bar_local.cashups(shift_id,business_id,outlet_id,submitted_by,counted_cash,expected_cash,
        variance,notes,proof_refs,operation_id)
      VALUES(v_shift.id,v_ctx.business_id,v_ctx.outlet_id,v_shift.staff_id,v_counted,v_expected,
        v_counted-v_expected,v_payload->>'notes','[]'::jsonb,(p_envelope->>'operation_id')::uuid)
      RETURNING * INTO v_cashup;
    ELSE
      UPDATE bar_local.cashups SET submitted_by=v_shift.staff_id,counted_cash=v_counted,expected_cash=v_expected,variance=v_counted-v_expected,
        notes=v_payload->>'notes',status='submitted',submitted_at=now(),reviewed_at=NULL,reviewed_by=NULL,
        decision_reason=NULL,review_operation_id=NULL,operation_id=(p_envelope->>'operation_id')::uuid
      WHERE id=v_cashup.id RETURNING * INTO v_cashup;
    END IF;
    IF v_attendance.id IS NOT NULL THEN
      UPDATE bar_local.workforce_attendance SET status='closed',clocked_out_at=now(),
        clock_out_note='Blind cash-up handover',clock_out_operation_id=(p_envelope->>'operation_id')::uuid
        WHERE id=v_attendance.id;
    END IF;
    v_financial:=jsonb_build_object('cashup_id',v_cashup.id,'shift_id',v_shift.id,'counted_by_staff_id',v_shift.staff_id,'assisted_by_staff_id',v_ctx.staff_id,'counted_cash',v_counted,
      'expected_cash',v_expected,'variance',v_counted-v_expected,'status','submitted');
    v_result:=jsonb_build_object('cashup_id',v_cashup.id,'shift_id',v_shift.id,'status','submitted',
      'counted_cash',v_counted,'shift_version',v_shift.version+1);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'cashup.submitted',(p_envelope->>'operation_id')::uuid,v_before,v_financial);
    v_events:=jsonb_build_array(jsonb_build_object('event_type','cashup.submitted','payload',v_financial));
    IF v_shift.status='open' THEN
      PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
        'shift.closed',(p_envelope->>'operation_id')::uuid,jsonb_build_object('status','open','version',v_shift.version),
        jsonb_build_object('shift_id',v_shift.id,'status','closed','version',v_shift.version+1));
      v_events:=jsonb_build_array(jsonb_build_object('event_type','shift.closed','payload',
        jsonb_build_object('shift_id',v_shift.id,'status','closed')))||v_events;
    END IF;
    IF v_attendance.id IS NOT NULL THEN
      PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
        'workforce.attendance.clocked_out',(p_envelope->>'operation_id')::uuid,
        v_attendance_before,bar_local.workforce_attendance_json(v_attendance.id));
      v_events:=v_events||jsonb_build_array(jsonb_build_object('event_type','workforce.attendance.clocked_out',
        'payload',bar_local.workforce_attendance_json(v_attendance.id)));
      v_result:=v_result||jsonb_build_object('attendance_id',v_attendance.id,'attendance_status','closed');
    END IF;
    v_result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,
      v_result,v_result,v_events,v_shift.business_date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_result,'result',v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_cashup_delegated_handover(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_cashup_delegated_handover(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_cashup_delegated_handover(text,uuid,jsonb,text,text) TO bar_local_runtime;


ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_attendance_handover;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_attendance_handover(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE v_result jsonb; v_data jsonb;
BEGIN
  v_result:=bar_local.query_dispatch_before_attendance_handover(p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  IF p_query='cashup.delegated_candidates' THEN
    SELECT COALESCE(jsonb_agg(item||jsonb_build_object('attendance_id',(SELECT a.id FROM bar_local.workforce_attendance a
      WHERE a.business_id=(v_result->'scope'->>'business_id')::uuid AND a.outlet_id=(v_result->'scope'->>'outlet_id')::uuid
        AND a.staff_id=(item->>'staff_id')::uuid AND a.status='open' AND (a.trading_shift_id IS NULL OR a.trading_shift_id=(item->>'shift_id')::uuid) LIMIT 1)) ORDER BY ordinal),'[]'::jsonb)
    INTO v_data FROM jsonb_array_elements(v_result->'data') WITH ORDINALITY AS entries(item,ordinal);
    v_result:=jsonb_set(v_result,'{data}',v_data);
  END IF;
  RETURN v_result;
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
