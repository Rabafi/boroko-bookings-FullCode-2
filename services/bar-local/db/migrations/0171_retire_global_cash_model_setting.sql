-- Cash handling is now an outlet-owned setting. Retire the old business-wide
-- `settings.update(cash_model)` writer so every live transition uses the
-- versioned outlet command and its outlet-row/open-cash guards. Preserve the
-- existing settings command for all other keys and preserve exact replays of
-- previously completed operations.

ALTER FUNCTION bar_local.cmd_settings_update(text, uuid, jsonb, text, text)
  RENAME TO cmd_settings_update_before_outlet_cash_model;
REVOKE ALL ON FUNCTION bar_local.cmd_settings_update_before_outlet_cash_model(text, uuid, jsonb, text, text)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.cmd_settings_update(
  p_token_hash text,
  p_device_id uuid,
  p_envelope jsonb,
  p_payload_hash text,
  p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_error jsonb;
  v_code text;
  v_message text;
BEGIN
  IF (p_envelope->'payload'->>'key') IS DISTINCT FROM 'cash_model' THEN
    RETURN bar_local.cmd_settings_update_before_outlet_cash_model(
      p_token_hash, p_device_id, p_envelope, p_payload_hash, p_approval_hash
    );
  END IF;

  v_ctx := bar_local.current_session(
    p_token_hash, p_device_id,
    (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,
    (p_envelope->>'business_id')::uuid,
    (p_envelope->>'outlet_id')::uuid
  );
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'settings.manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true,
        'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;

  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    PERFORM bar_local.raise_business('CASH_MODEL_MOVED',
      'Cash handling is now set for each outlet. Refresh Settings and save the selected outlet’s cash model.');
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_settings_update(text, uuid, jsonb, text, text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_settings_update(text, uuid, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_settings_update(text, uuid, jsonb, text, text) TO bar_local_runtime;

