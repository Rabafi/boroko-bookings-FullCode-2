-- The cash-model setting changes how cash is owned and counted at an outlet.
-- A change must never be applied while a shift is open, a drawer period is
-- unfinished or awaiting review, or a cash-up is unreviewed. The guard is
-- server-side and atomic with the version check and the update itself; the
-- Settings screen confirmation is guidance only, never the safety boundary.
--
-- Follow the established query_dispatch wrapper pattern: rename the previous
-- function to a unique name, revoke it from the runtime role, then create a new
-- function of the original name/ signature that calls the predecessor only
-- after the guard passes. All functions here are SECURITY DEFINER, so the
-- wrapper's owner can call the revoked predecessor.

ALTER FUNCTION bar_local.cmd_settings_update(text,uuid,jsonb,text,text)
  RENAME TO cmd_settings_update_before_safe_cash_model;
REVOKE ALL ON FUNCTION bar_local.cmd_settings_update_before_safe_cash_model(text,uuid,jsonb,text,text)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.cmd_settings_update(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_current integer;
  v_current_value jsonb;
  v_result jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'settings.manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    SELECT value, version INTO v_current_value, v_current FROM bar_local.settings WHERE key = v_payload->>'key' FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The setting is not recognised.');
    END IF;
    PERFORM bar_local.validate_setting_value(v_payload->>'key', v_payload->'value');
    IF v_payload->>'expected_version' IS NOT NULL AND v_current <> (v_payload->>'expected_version')::integer THEN
      PERFORM bar_local.raise_business('VERSION_CONFLICT', 'The setting changed on another till.');
    END IF;
    -- Only a real cash-model change is guarded. Every other setting, and a
    -- retry of an already submitted cash-model operation, keeps its prior
    -- behaviour verbatim.
    IF v_payload->>'key' = 'cash_model' AND v_payload->'value' IS DISTINCT FROM v_current_value THEN
      IF EXISTS (SELECT 1 FROM bar_local.shifts
                  WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id AND status = 'open') THEN
        PERFORM bar_local.raise_business('CASH_MODEL_BLOCKED',
          'Close every open shift before changing the cash model.');
      END IF;
      IF EXISTS (SELECT 1 FROM bar_local.drawer_periods
                  WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
                    AND (status IN ('open','submitted','rejected') OR reviewed_at IS NULL)) THEN
        PERFORM bar_local.raise_business('CASH_MODEL_BLOCKED',
          'Settle and review every drawer period before changing the cash model.');
      END IF;
      IF EXISTS (SELECT 1 FROM bar_local.cashups
                  WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
                    AND reviewed_at IS NULL) THEN
        PERFORM bar_local.raise_business('CASH_MODEL_BLOCKED',
          'Review every pending cash-up before changing the cash model.');
      END IF;
    END IF;
    UPDATE bar_local.settings
       SET value = v_payload->'value', version = version + 1, updated_at = now()
     WHERE key = v_payload->>'key';
    v_result := jsonb_build_object('key', v_payload->>'key', 'value', v_payload->'value', 'version', v_current + 1);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'settings.updated', (p_envelope->>'operation_id')::uuid, NULL, v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result, jsonb_build_array(jsonb_build_object('event_type','settings.updated','payload',v_result)), bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.cmd_settings_update(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_settings_update(text,uuid,jsonb,text,text) TO bar_local_runtime;
