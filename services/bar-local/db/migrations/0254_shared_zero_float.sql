-- R06: in a shared-drawer outlet a Till shift carries zero staff float —
-- the physical float lives on the drawer period, opened once. A nonzero
-- (or negative) opening float on shift.open would silently create a second
-- cash pool. This wrapper locks the outlet row (serialising with cash-model
-- changes), delegates to the existing cmd_shift_open body inside a
-- sub-block, and refuses shared-outlet nonzero floats (and negative floats
-- anywhere) with a durable recorded refusal and full rollback. Replays of
-- already-committed shifts are never re-judged.

ALTER FUNCTION bar_local.cmd_shift_open(text, uuid, jsonb, text, text)
  RENAME TO cmd_shift_open_before_shared_zero_float;
REVOKE ALL ON FUNCTION bar_local.cmd_shift_open_before_shared_zero_float(text, uuid, jsonb, text, text)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_shift_open(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_payload jsonb := p_envelope->'payload';
  v_result jsonb;
  v_ctx bar_local.session_context;
  v_error jsonb;
  v_code text;
  v_message text;
  v_cash_model text;
  v_float numeric;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id,
    (p_envelope->>'authority_id')::uuid, (p_envelope->>'authority_epoch')::bigint,
    (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  SELECT cash_model INTO v_cash_model FROM bar_local.outlets
   WHERE id = v_ctx.outlet_id AND business_id = v_ctx.business_id FOR SHARE;
  v_float := NULLIF(v_payload->>'opening_float', '')::numeric;

  BEGIN
    v_result := bar_local.cmd_shift_open_before_shared_zero_float(
      p_token_hash, p_device_id, p_envelope, p_payload_hash, p_approval_hash);
    IF COALESCE(v_result->>'ok', 'false') = 'true'
       AND COALESCE(v_result->>'replayed', 'false') <> 'true' THEN
      IF v_float IS NOT NULL AND v_float < 0 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED',
          'The opening float cannot be negative. Enter 0.00 when you have no cash float.');
      END IF;
      IF v_cash_model = 'shared_drawer' AND COALESCE(v_float, 0) <> 0 THEN
        PERFORM bar_local.raise_business('SHARED_DRAWER_ZERO_FLOAT',
          'This outlet counts one shared drawer — a Till shift carries no personal float. Open the shift with 0.00; the float lives on the shared drawer period.');
      END IF;
    END IF;
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    IF v_code NOT IN ('SHARED_DRAWER_ZERO_FLOAT', 'VALIDATION_FAILED') THEN RAISE; END IF;
    -- Only our own raises reach here with these codes from the post-check;
    -- delegate refusals already returned as jsonb above. If the delegate
    -- itself refused with VALIDATION_FAILED it returned normally, so any
    -- exception here is ours and the sub-block rollback is complete.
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
GRANT EXECUTE ON FUNCTION bar_local.cmd_shift_open(text, uuid, jsonb, text, text) TO bar_local_runtime;
