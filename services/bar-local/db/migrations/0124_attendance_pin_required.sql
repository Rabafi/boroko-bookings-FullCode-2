-- Require staff-entered PIN approval for local attendance mutations.
-- Migration 0117 introduced approval consumption but allowed omission. This
-- forward replacement makes the selected staff member's approval mandatory
-- for both clock-in and clock-out while preserving operation claims, scope,
-- row locks, audit records, the Till guard, and same-operation replay.
-- Require staff-entered PIN approval for every local attendance mutation.
--
-- The original workforce clock functions let any actor with staff.manage record
-- attendance without proving the target operator's identity, and a bare clock
-- out could strand an open Till shift / unsubmitted cash-up. This forward
-- migration keeps the operation claim/receipt contract, the feature gate, the
-- outlet/business scope, the row locks, the audit trail and every existing
-- evidence field. It adds, inside the same atomic command:
--   * mandatory consumption of the operator's own 'staff.manage' PIN approval,
--     bound to the exact operation and the clocked staff member;
--   * optional persistence of the clock-in role and expected hours supplied by
--     the original shared-terminal screens (the attendance table gains two
--     nullable columns and its read view returns them);
--   * a clock-out guard that refuses to close attendance while that operator
--     still has an open Till shift, directing the operator to the atomic
--     handover commands instead.
-- Same-key replay still returns the original receipt before any new approval
-- is consumed or any new side effect occurs.

ALTER TABLE bar_local.workforce_attendance
  ADD COLUMN IF NOT EXISTS role_label text,
  ADD COLUMN IF NOT EXISTS expected_hours numeric(5,2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'workforce_attendance_expected_hours_check'
       AND conrelid = 'bar_local.workforce_attendance'::regclass
  ) THEN
    ALTER TABLE bar_local.workforce_attendance
      ADD CONSTRAINT workforce_attendance_expected_hours_check
      CHECK (expected_hours IS NULL OR (expected_hours > 0 AND expected_hours <= 24));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION bar_local.workforce_attendance_json(p_attendance_id uuid)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'attendance_id', a.id, 'work_date', a.work_date, 'status', a.status,
    'clocked_in_at', a.clocked_in_at, 'clocked_out_at', a.clocked_out_at,
    'minutes_worked', round(extract(epoch FROM (COALESCE(a.clocked_out_at, now()) - a.clocked_in_at)) / 60)::integer,
    'note', a.note, 'clock_out_note', a.clock_out_note,
    'staff_id', a.staff_id, 'display_name', st.display_name, 'staff_role', st.role, 'staff_status', st.status,
    'role_label', a.role_label, 'expected_hours', a.expected_hours,
    'workforce_shift_id', a.workforce_shift_id,
    'shift_work_date', ws.work_date,
    'shift_starts_at', to_char(ws.starts_at, 'HH24:MI'),
    'shift_ends_at', to_char(ws.ends_at, 'HH24:MI'),
    'trading_shift_id', a.trading_shift_id
  )
  FROM bar_local.workforce_attendance a
  JOIN bar_local.staff st ON st.id = a.staff_id
  LEFT JOIN bar_local.workforce_shifts ws ON ws.id = a.workforce_shift_id
  WHERE a.id = p_attendance_id;
$$;

CREATE OR REPLACE FUNCTION bar_local.cmd_workforce_clock_in(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_staff_id uuid := COALESCE(NULLIF(v_payload->>'staff_id', '')::uuid, NULL);
  v_staff bar_local.staff%ROWTYPE;
  v_roster bar_local.workforce_shifts%ROWTYPE;
  v_attendance bar_local.workforce_attendance%ROWTYPE;
  v_today date := bar_local.current_business_date();
  v_role text;
  v_expected_hours text;
  v_data jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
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
    v_staff_id := COALESCE(v_staff_id, v_ctx.staff_id);
    SELECT * INTO v_staff FROM bar_local.staff
     WHERE id = v_staff_id AND business_id = v_ctx.business_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('STAFF_NOT_FOUND', 'The selected staff member does not belong to this business.');
    END IF;
    IF v_staff.status <> 'active' THEN
      PERFORM bar_local.raise_business('STAFF_INACTIVE', 'Suspended staff cannot clock in.');
    END IF;
    IF EXISTS (
      SELECT 1 FROM bar_local.workforce_attendance
       WHERE business_id = v_ctx.business_id AND staff_id = v_staff_id AND status = 'open'
    ) THEN
      PERFORM bar_local.raise_business('ATTENDANCE_ALREADY_OPEN', 'This staff member already has an open attendance record.');
    END IF;
    IF NULLIF(v_payload->>'workforce_shift_id', '') IS NOT NULL THEN
      SELECT * INTO v_roster FROM bar_local.workforce_shifts
       WHERE id = (v_payload->>'workforce_shift_id')::uuid
         AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
       FOR UPDATE;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('WORKFORCE_SHIFT_NOT_FOUND', 'The roster shift could not be found in this outlet.');
      END IF;
      IF v_roster.status <> 'scheduled' THEN
        PERFORM bar_local.raise_business('WORKFORCE_SHIFT_STATE_CONFLICT', 'A cancelled roster shift cannot be used to clock in.');
      END IF;
      IF v_roster.staff_id <> v_staff_id THEN
        PERFORM bar_local.raise_business('WORKFORCE_SHIFT_NOT_FOUND', 'The roster shift is assigned to another staff member.');
      END IF;
      IF v_roster.work_date <> v_today
         AND NOT (v_roster.work_date = v_today - 1 AND v_roster.ends_at < v_roster.starts_at) THEN
        PERFORM bar_local.raise_business('WORKFORCE_SHIFT_STATE_CONFLICT', 'The roster shift is not current for this business date.');
      END IF;
    END IF;
    IF NULLIF(v_payload->>'trading_shift_id', '') IS NOT NULL THEN
      PERFORM 1 FROM bar_local.shifts
       WHERE id = (v_payload->>'trading_shift_id')::uuid
         AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('SHIFT_SCOPE_MISMATCH', 'The trading shift does not belong to this outlet.');
      END IF;
    END IF;
    v_role := NULLIF(btrim(COALESCE(v_payload->>'role', '')), '');
    v_expected_hours := NULLIF(btrim(COALESCE(v_payload->>'expected_hours', '')), '');
    IF v_role IS NOT NULL AND length(v_role) > 40 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The clock-in role is too long.');
    END IF;
    IF v_expected_hours IS NOT NULL AND (
        v_expected_hours !~ '^[0-9]{1,2}(\.[0-9]{1,2})?$'
        OR v_expected_hours::numeric <= 0 OR v_expected_hours::numeric > 24) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Expected hours must be greater than zero and at most 24.');
    END IF;
    IF NULLIF(v_payload->>'approval_id', '') IS NULL THEN
      PERFORM bar_local.raise_business('APPROVAL_REQUIRED', 'The staff member’s PIN approval is required before recording attendance.');
    END IF;
    IF p_approval_hash IS NULL THEN
      PERFORM bar_local.raise_business('APPROVAL_REQUIRED', 'The operator PIN approval hash is missing. Re-enter the PIN before recording attendance.');
    END IF;
    PERFORM bar_local.consume_drawer_approval(
      (v_payload->>'approval_id')::uuid, p_approval_hash, 'staff.manage',
      v_ctx.business_id, v_ctx.outlet_id, v_staff_id);
    INSERT INTO bar_local.workforce_attendance
      (business_id, outlet_id, staff_id, workforce_shift_id, trading_shift_id, work_date,
       note, role_label, expected_hours, clock_in_operation_id)
    VALUES
      (v_ctx.business_id, v_ctx.outlet_id, v_staff_id,
       NULLIF(v_payload->>'workforce_shift_id', '')::uuid,
       NULLIF(v_payload->>'trading_shift_id', '')::uuid,
       v_today, NULLIF(trim(v_payload->>'note'), ''), v_role, v_expected_hours::numeric,
       (p_envelope->>'operation_id')::uuid)
    RETURNING * INTO v_attendance;
    v_data := bar_local.workforce_attendance_json(v_attendance.id);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'workforce.attendance.clocked_in', (p_envelope->>'operation_id')::uuid, NULL, v_data);
    v_data := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_data, v_data, jsonb_build_array(jsonb_build_object('event_type','workforce.attendance.clocked_in','payload',v_data)),
      v_today);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_data, 'result', v_data);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cmd_workforce_clock_out(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_attendance bar_local.workforce_attendance%ROWTYPE;
  v_before jsonb;
  v_data jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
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
     WHERE id = (v_payload->>'attendance_id')::uuid
       AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('ATTENDANCE_NOT_FOUND', 'The attendance record could not be found in this outlet.');
    END IF;
    IF v_attendance.status <> 'open' THEN
      PERFORM bar_local.raise_business('ATTENDANCE_STATE_CONFLICT', 'The attendance record is already closed.');
    END IF;
    -- A bare clock-out must not strand an open Till shift or its unsubmitted
    -- cash-up. The operator's identity and the Till close are committed
    -- together by drawer.period.handover / cashup.delegated_handover.
    IF EXISTS (
      SELECT 1 FROM bar_local.shifts s
       WHERE s.business_id = v_ctx.business_id AND s.outlet_id = v_ctx.outlet_id
         AND s.staff_id = v_attendance.staff_id AND s.status = 'open'
    ) THEN
      PERFORM bar_local.raise_business('CASHUP_REQUIRED_FOR_CLOCK_OUT',
        'This operator still has an open Till shift or an unsubmitted cash-up. Close it with the atomic handover (drawer.period.handover or cashup.delegated_handover) before clocking out.');
    END IF;
    IF NULLIF(v_payload->>'approval_id', '') IS NULL THEN
      PERFORM bar_local.raise_business('APPROVAL_REQUIRED', 'The staff member’s PIN approval is required before clocking out.');
    END IF;
    IF p_approval_hash IS NULL THEN
      PERFORM bar_local.raise_business('APPROVAL_REQUIRED', 'The operator PIN approval hash is missing. Re-enter the PIN before clocking out.');
    END IF;
    PERFORM bar_local.consume_drawer_approval(
      (v_payload->>'approval_id')::uuid, p_approval_hash, 'staff.manage',
      v_ctx.business_id, v_ctx.outlet_id, v_attendance.staff_id);
    v_before := bar_local.workforce_attendance_json(v_attendance.id);
    UPDATE bar_local.workforce_attendance
       SET status = 'closed', clocked_out_at = now(), clock_out_note = NULLIF(trim(v_payload->>'note'), ''),
           clock_out_operation_id = (p_envelope->>'operation_id')::uuid
     WHERE id = v_attendance.id
     RETURNING * INTO v_attendance;
    v_data := bar_local.workforce_attendance_json(v_attendance.id);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'workforce.attendance.clocked_out', (p_envelope->>'operation_id')::uuid, v_before, v_data);
    v_data := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_data, v_data, jsonb_build_array(jsonb_build_object('event_type','workforce.attendance.clocked_out','payload',v_data)),
      (v_data->>'work_date')::date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_data, 'result', v_data);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_workforce_clock_in(text, uuid, jsonb, text, text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_workforce_clock_out(text, uuid, jsonb, text, text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_workforce_clock_in(text, uuid, jsonb, text, text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_workforce_clock_out(text, uuid, jsonb, text, text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_workforce_clock_in(text, uuid, jsonb, text, text) SET search_path = pg_catalog, bar_local;
ALTER FUNCTION bar_local.cmd_workforce_clock_out(text, uuid, jsonb, text, text) SET search_path = pg_catalog, bar_local;

REVOKE ALL ON FUNCTION bar_local.cmd_workforce_clock_in(text, uuid, jsonb, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION bar_local.cmd_workforce_clock_out(text, uuid, jsonb, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION bar_local.cmd_workforce_clock_in(text, uuid, jsonb, text, text) FROM bar_local_runtime;
REVOKE ALL ON FUNCTION bar_local.cmd_workforce_clock_out(text, uuid, jsonb, text, text) FROM bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_workforce_clock_in(text, uuid, jsonb, text, text) TO bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_workforce_clock_out(text, uuid, jsonb, text, text) TO bar_local_runtime;

REVOKE ALL ON bar_local.workforce_attendance FROM PUBLIC;
REVOKE ALL ON bar_local.workforce_attendance FROM bar_local_runtime;
