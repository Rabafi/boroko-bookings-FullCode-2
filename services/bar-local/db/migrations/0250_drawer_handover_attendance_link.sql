-- R08: a shared-drawer handover that omits attendance_id closed the Till
-- shift but left attendance open, after which both clock-out paths refused
-- forever (they require a committed handover containing both IDs). This
-- wrapper retains the 0100 body verbatim (renamed) and, inside the same
-- transaction, serialises on the operator's staff row (the same lock
-- clock-in takes), then refuses ATTENDANCE_LINK_REQUIRED when matching
-- open attendance exists but was not linked. The refusal rolls back the
-- delegate's shift close, count and claim atomically and is recorded
-- durably under the same operation id. Verified no-attendance handovers
-- and exact replays of already-committed operations are unchanged.

ALTER FUNCTION bar_local.cmd_drawer_period_handover(text, uuid, jsonb, text, text)
  RENAME TO cmd_drawer_period_handover_before_attendance_link;
REVOKE ALL ON FUNCTION bar_local.cmd_drawer_period_handover_before_attendance_link(text, uuid, jsonb, text, text)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_drawer_period_handover(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_payload jsonb := p_envelope->'payload';
  v_result jsonb;
  v_ctx bar_local.session_context;
  v_error jsonb;
  v_code text;
  v_message text;
  v_staff_id uuid;
BEGIN
  -- Serialise with clock-in/out for this operator before the delegate runs.
  SELECT staff_id INTO v_staff_id FROM bar_local.shifts
   WHERE id = NULLIF(v_payload->>'shift_id', '')::uuid
     AND business_id = (p_envelope->>'business_id')::uuid
     AND outlet_id = (p_envelope->>'outlet_id')::uuid;
  IF v_staff_id IS NOT NULL THEN
    PERFORM 1 FROM bar_local.staff WHERE id = v_staff_id FOR SHARE;
  END IF;

  BEGIN
    v_result := bar_local.cmd_drawer_period_handover_before_attendance_link(
      p_token_hash, p_device_id, p_envelope, p_payload_hash, p_approval_hash);
    IF COALESCE(v_result->>'ok', 'false') = 'true'
       AND COALESCE(v_result->>'replayed', 'false') <> 'true'
       AND NULLIF(v_payload->>'attendance_id', '') IS NULL
       AND v_staff_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM bar_local.workforce_attendance
                    WHERE business_id = (p_envelope->>'business_id')::uuid
                      AND outlet_id = (p_envelope->>'outlet_id')::uuid
                      AND staff_id = v_staff_id AND status = 'open') THEN
      PERFORM bar_local.raise_business('ATTENDANCE_LINK_REQUIRED',
        'This operator is clocked in. Submit the handover together with their attendance so the shift and time record close together.');
    END IF;
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    IF v_code <> 'ATTENDANCE_LINK_REQUIRED' THEN RAISE; END IF;
    v_ctx := bar_local.current_session(p_token_hash, p_device_id,
      (p_envelope->>'authority_id')::uuid, (p_envelope->>'authority_epoch')::bigint,
      (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
    INSERT INTO bar_local.operations
      (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id,
       actor_staff_id, command, payload_hash, payload, status)
    VALUES ((p_envelope->>'operation_id')::uuid,
      (p_envelope->>'authority_id')::uuid, (p_envelope->>'authority_epoch')::bigint,
      v_ctx.business_id, v_ctx.outlet_id, v_ctx.device_id, v_ctx.staff_id,
      p_envelope->>'command', p_payload_hash, v_payload, 'executing')
    ON CONFLICT (operation_id) DO NOTHING;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
  RETURN v_result;
END;
$$;
GRANT EXECUTE ON FUNCTION bar_local.cmd_drawer_period_handover(text, uuid, jsonb, text, text) TO bar_local_runtime;
