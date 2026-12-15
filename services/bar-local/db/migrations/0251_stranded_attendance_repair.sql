-- R08 (historical repair): shifts closed by pre-0250 handovers that omitted
-- attendance_id left attendance open forever. This migration adds:
--  * workforce.attendance.stranded (read-only diagnostic): open attendance
--    whose trading shift already closed with a committed handover that did
--    not link this attendance, with conflict evidence.
--  * workforce.attendance.repair_clock_out: a separately versioned,
--    manager-reviewed correction. It never edits the posted handover or
--    count, never backdates silently (the manager supplies the confirmed
--    clock-out time, validated against the evidence), refuses overlapping
--    open work and finalised payroll periods, and records before/after
--    audit + outbox in the same transaction. The general 0143 clock-out
--    rule is unchanged.

-- ---------------------------------------------------------------------------
-- Diagnostic query
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION bar_local.query_workforce_attendance_stranded(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_outlet uuid;
  v_limit integer;
  v_watermark bigint;
  v_as_of text;
  v_scope jsonb;
  v_data jsonb;
  v_has_more boolean := false;
  v_next text;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'staff.manage');
  v_outlet := bar_local.query_outlet(v_ctx, v_filters);
  v_limit := bar_local.query_limit(v_filters, 200, 500);
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope := jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_outlet,
    'actor_staff_id', v_ctx.staff_id, 'role', v_ctx.role, 'device_id', v_ctx.device_id);

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.clocked_in_at, x.attendance_id), '[]'::jsonb) INTO v_data
    FROM (SELECT a.id AS attendance_id, a.staff_id, st.display_name AS staff_name,
                 a.work_date, a.clocked_in_at, a.trading_shift_id,
                 s.status AS shift_status, s.closed_at AS shift_closed_at,
                 ho.operation_id AS handover_operation_id,
                 dc.counted_cash AS handover_counted_cash,
                 EXISTS (SELECT 1 FROM bar_local.shifts s2
                          WHERE s2.business_id = a.business_id AND s2.outlet_id = a.outlet_id
                            AND s2.staff_id = a.staff_id AND s2.status = 'open'
                            AND s2.id IS DISTINCT FROM a.trading_shift_id) AS has_other_open_shift,
                 (SELECT count(*) FROM bar_local.tabs t
                   WHERE t.business_id = a.business_id AND t.outlet_id = a.outlet_id
                     AND t.owner_staff_id = a.staff_id AND t.status = 'open') AS open_tab_count,
                 EXISTS (SELECT 1 FROM bar_local.payroll_runs pr
                          WHERE pr.business_id = a.business_id AND pr.outlet_id = a.outlet_id
                            AND pr.status = 'finalised'
                            AND a.work_date >= pr.period_start AND a.work_date <= pr.period_end) AS payroll_period_locked
            FROM bar_local.workforce_attendance a
            JOIN bar_local.staff st ON st.id = a.staff_id AND st.business_id = a.business_id
            JOIN bar_local.shifts s ON s.id = a.trading_shift_id
           AND s.business_id = a.business_id AND s.outlet_id = a.outlet_id
           AND s.staff_id = a.staff_id AND s.status = 'closed'
            JOIN bar_local.operations ho
              ON ho.command IN ('drawer.period.handover', 'cashup.delegated_handover')
             AND ho.status = 'committed'
             AND ho.result->>'shift_id' = s.id::text
            LEFT JOIN bar_local.drawer_counts dc ON dc.operation_id = ho.operation_id
           WHERE a.business_id = v_ctx.business_id AND a.outlet_id = v_outlet
             AND a.status = 'open'
             AND NOT EXISTS (SELECT 1 FROM bar_local.operations paired
                              WHERE paired.command IN ('drawer.period.handover', 'cashup.delegated_handover')
                                AND paired.status = 'committed'
                                AND paired.result->>'attendance_id' = a.id::text)
           ORDER BY a.clocked_in_at, a.id
           LIMIT v_limit + 1) x;
  IF jsonb_array_length(v_data) > v_limit THEN
    v_data := v_data - v_limit;
    v_has_more := true;
    v_next := v_data->-1->>'attendance_id';
  END IF;

  RETURN jsonb_build_object(
    'data', v_data,
    'pagination', jsonb_build_object('next_cursor', v_next, 'has_more', v_has_more),
    'snapshot_watermark', COALESCE(v_watermark, 0), 'scope', v_scope, 'as_of', v_as_of,
    'complete', true, 'unavailable', '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_workforce_attendance_stranded(text, uuid, uuid, bigint, jsonb) FROM PUBLIC, bar_local_runtime;

ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb)
  RENAME TO query_dispatch_before_stranded_attendance;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_stranded_attendance(text, uuid, uuid, bigint, text, jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint,
  p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF p_query = 'workforce.attendance.stranded' THEN
    RETURN bar_local.query_workforce_attendance_stranded(
      p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_filters);
  END IF;
  RETURN bar_local.query_dispatch_before_stranded_attendance(
    p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) TO bar_local_runtime;

-- ---------------------------------------------------------------------------
-- Reviewed repair command
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION bar_local.cmd_workforce_attendance_repair_clock_out(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_attendance bar_local.workforce_attendance%ROWTYPE;
  v_shift bar_local.shifts%ROWTYPE;
  v_before jsonb;
  v_result jsonb;
  v_receipt jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
  v_confirmed timestamptz;
  v_reason text := btrim(COALESCE(v_payload->>'reason', ''));
  v_approver uuid;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'staff.manage');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    SELECT * INTO v_attendance FROM bar_local.workforce_attendance
     WHERE id = NULLIF(v_payload->>'attendance_id', '')::uuid
       AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('ATTENDANCE_NOT_FOUND', 'That attendance record does not exist in this outlet.');
    END IF;
    IF v_attendance.status <> 'open' THEN
      PERFORM bar_local.raise_business('ATTENDANCE_STATE_CONFLICT', 'That attendance is already closed.');
    END IF;
    IF length(v_reason) < 10 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Enter a correction reason of at least 10 characters explaining the evidence for this repair.');
    END IF;
    v_confirmed := NULLIF(v_payload->>'confirmed_clocked_out_at', '')::timestamptz;
    IF v_confirmed IS NULL OR v_confirmed < v_attendance.clocked_in_at OR v_confirmed > now() + interval '5 minutes' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The confirmed clock-out time must be at or after clock-in and not in the future.');
    END IF;
    -- Evidence: the linked (or a later closed) Till shift must already have
    -- a committed handover. Repair fixes time only; it never invents the
    -- missing financial close.
    SELECT * INTO v_shift FROM bar_local.shifts
     WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
       AND staff_id = v_attendance.staff_id AND status = 'closed'
       AND (id = v_attendance.trading_shift_id OR closed_at >= v_attendance.clocked_in_at)
     ORDER BY closed_at DESC
     LIMIT 1;
    IF NOT FOUND OR NOT EXISTS (
      SELECT 1 FROM bar_local.operations o
       WHERE o.command IN ('drawer.period.handover', 'cashup.delegated_handover')
         AND o.status = 'committed' AND o.result->>'shift_id' = v_shift.id::text
    ) AND NOT EXISTS (
      SELECT 1 FROM bar_local.cashups c WHERE c.shift_id = v_shift.id AND c.status IN ('submitted', 'approved')
    ) THEN
      PERFORM bar_local.raise_business('ATTENDANCE_REPAIR_NOT_EVIDENCED',
        'No committed handover evidence exists for this attendance. Use the ordinary handover and clock-out flow instead.');
    END IF;
    IF v_confirmed < v_shift.closed_at - interval '2 seconds' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED',
        'The confirmed clock-out time is before the evidenced Till shift close. Use the handover time as evidence.');
    END IF;
    IF EXISTS (SELECT 1 FROM bar_local.shifts s
       WHERE s.business_id = v_ctx.business_id AND s.outlet_id = v_ctx.outlet_id
         AND s.staff_id = v_attendance.staff_id AND s.status = 'open' AND s.id <> v_shift.id) THEN
      PERFORM bar_local.raise_business('ATTENDANCE_STATE_CONFLICT',
        'This staff member has another open Till shift. Resolve that work before repairing old attendance.');
    END IF;
    IF EXISTS (SELECT 1 FROM bar_local.tabs t
       WHERE t.business_id = v_ctx.business_id AND t.outlet_id = v_ctx.outlet_id
         AND t.owner_staff_id = v_attendance.staff_id AND t.status = 'open') THEN
      PERFORM bar_local.raise_business('ATTENDANCE_STATE_CONFLICT',
        'This staff member still owns open tabs. Settle or transfer them before repairing attendance.');
    END IF;
    IF EXISTS (SELECT 1 FROM bar_local.payroll_runs pr
       WHERE pr.business_id = v_ctx.business_id AND pr.outlet_id = v_ctx.outlet_id
         AND pr.status = 'finalised'
         AND v_attendance.work_date >= pr.period_start AND v_attendance.work_date <= pr.period_end) THEN
      PERFORM bar_local.raise_business('PAYROLL_PERIOD_LOCKED',
        'This attendance falls in a finalised payroll period. Surface it for payroll review instead of editing it here.');
    END IF;
    IF NULLIF(v_payload->>'approval_id', '') IS NULL OR p_approval_hash IS NULL THEN
      PERFORM bar_local.raise_business('APPROVAL_REQUIRED', 'An independent manager approval bound to this exact repair is required.');
    END IF;
    SELECT approved_by INTO v_approver FROM bar_local.approvals
     WHERE id = (v_payload->>'approval_id')::uuid;
    IF FOUND AND v_approver = v_attendance.staff_id THEN
      PERFORM bar_local.raise_business('APPROVAL_INVALID',
        'The staff member whose attendance is being repaired cannot approve their own correction.');
    END IF;
    v_approver := bar_local.consume_approval((v_payload->>'approval_id')::uuid, p_approval_hash, 'staff.manage',
      v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id);
    IF v_approver = v_attendance.staff_id THEN
      PERFORM bar_local.raise_business('APPROVAL_INVALID',
        'The staff member whose attendance is being repaired cannot approve their own correction.');
    END IF;
    v_before := bar_local.workforce_attendance_json(v_attendance.id);
    UPDATE bar_local.workforce_attendance
       SET status = 'closed', clocked_out_at = v_confirmed,
           clock_out_note = 'Manager-reviewed correction: ' || v_reason,
           clock_out_operation_id = (p_envelope->>'operation_id')::uuid
     WHERE id = v_attendance.id;
    v_result := jsonb_build_object(
      'attendance_id', v_attendance.id, 'attendance_status', 'closed',
      'clocked_out_at', v_confirmed, 'correction', true,
      'shift_id', v_shift.id, 'staff_id', v_attendance.staff_id);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'workforce.attendance.repaired', (p_envelope->>'operation_id')::uuid,
      v_before, bar_local.workforce_attendance_json(v_attendance.id));
    v_receipt := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'workforce.attendance.repaired', 'payload', v_result)),
      v_shift.business_date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_receipt, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_workforce_attendance_repair_clock_out(text, uuid, jsonb, text, text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_workforce_attendance_repair_clock_out(text, uuid, jsonb, text, text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_workforce_attendance_repair_clock_out(text, uuid, jsonb, text, text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_workforce_attendance_repair_clock_out(text, uuid, jsonb, text, text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_workforce_attendance_repair_clock_out(text, uuid, jsonb, text, text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES('cmd_workforce_attendance_repair_clock_out')
ON CONFLICT DO NOTHING;
