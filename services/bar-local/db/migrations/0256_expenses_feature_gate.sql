-- R02 deferred gap: expenses are part of the Accounting & Workforce
-- bundle in the commercial catalogue and the Bar shell gates the route on
-- it, but the SQL asserted capability only. A direct API caller without
-- the bundle could read/write expenses. Gate the two commands and both
-- reads on the signed entitlement feature, server-side. Command wrappers
-- delegate inside a sub-block (0247 pattern) so a missing feature rolls
-- back atomically with a durable recorded refusal; replays of already
-- committed operations are never re-judged.

CREATE OR REPLACE FUNCTION bar_local._assert_expenses_feature_refusal(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id,
    (p_envelope->>'authority_id')::uuid, (p_envelope->>'authority_epoch')::bigint,
    (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  INSERT INTO bar_local.operations
    (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id,
     actor_staff_id, command, payload_hash, payload, status)
  VALUES ((p_envelope->>'operation_id')::uuid,
    (p_envelope->>'authority_id')::uuid, (p_envelope->>'authority_epoch')::bigint,
    v_ctx.business_id, v_ctx.outlet_id, v_ctx.device_id, v_ctx.staff_id,
    p_envelope->>'command', p_payload_hash, p_payload, 'executing')
  ON CONFLICT (operation_id) DO NOTHING;
  v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, 'ENTITLEMENT_DENIED',
    'This local authority does not hold the signed entitlement for bar_accounting_workforce (expenses).');
  RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
END;
$$;
REVOKE ALL ON FUNCTION bar_local._assert_expenses_feature_refusal(text, uuid, jsonb, text, jsonb) FROM PUBLIC, bar_local_runtime;

ALTER FUNCTION bar_local.cmd_expense_create(text, uuid, jsonb, text, text)
  RENAME TO cmd_expense_create_before_feature_gate;
REVOKE ALL ON FUNCTION bar_local.cmd_expense_create_before_feature_gate(text, uuid, jsonb, text, text)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_expense_create(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_result jsonb;
BEGIN
  BEGIN
    v_result := bar_local.cmd_expense_create_before_feature_gate(
      p_token_hash, p_device_id, p_envelope, p_payload_hash, p_approval_hash);
    IF COALESCE(v_result->>'ok', 'false') = 'true'
       AND COALESCE(v_result->>'replayed', 'false') <> 'true' THEN
      PERFORM bar_local.assert_feature('bar_accounting_workforce');
    END IF;
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    DECLARE v_code text;
    BEGIN
      GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL;
      IF v_code <> 'ENTITLEMENT_DENIED' THEN RAISE; END IF;
    END;
    RETURN bar_local._assert_expenses_feature_refusal(
      p_token_hash, p_device_id, p_envelope, p_payload_hash, p_envelope->'payload');
  END;
  RETURN v_result;
END;
$$;
GRANT EXECUTE ON FUNCTION bar_local.cmd_expense_create(text, uuid, jsonb, text, text) TO bar_local_runtime;

ALTER FUNCTION bar_local.cmd_expense_void(text, uuid, jsonb, text, text)
  RENAME TO cmd_expense_void_before_feature_gate;
REVOKE ALL ON FUNCTION bar_local.cmd_expense_void_before_feature_gate(text, uuid, jsonb, text, text)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_expense_void(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_result jsonb;
BEGIN
  BEGIN
    v_result := bar_local.cmd_expense_void_before_feature_gate(
      p_token_hash, p_device_id, p_envelope, p_payload_hash, p_approval_hash);
    IF COALESCE(v_result->>'ok', 'false') = 'true'
       AND COALESCE(v_result->>'replayed', 'false') <> 'true' THEN
      PERFORM bar_local.assert_feature('bar_accounting_workforce');
    END IF;
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    DECLARE v_code text;
    BEGIN
      GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL;
      IF v_code <> 'ENTITLEMENT_DENIED' THEN RAISE; END IF;
    END;
    RETURN bar_local._assert_expenses_feature_refusal(
      p_token_hash, p_device_id, p_envelope, p_payload_hash, p_envelope->'payload');
  END;
  RETURN v_result;
END;
$$;
GRANT EXECUTE ON FUNCTION bar_local.cmd_expense_void(text, uuid, jsonb, text, text) TO bar_local_runtime;

-- Reads: intercept at the dispatcher head; feature check happens before
-- delegating (read-only, no claim semantics involved).
ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb)
  RENAME TO query_dispatch_before_expenses_feature_gate;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_expenses_feature_gate(text, uuid, uuid, bigint, text, jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint,
  p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF p_query IN ('expenses.list', 'expense.get') THEN
    PERFORM bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
    PERFORM bar_local.assert_feature('bar_accounting_workforce');
  END IF;
  RETURN bar_local.query_dispatch_before_expenses_feature_gate(
    p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) TO bar_local_runtime;
