-- R07: cashup.returned_mine is an own-only projection (the WHERE clause
-- forces the session staff member, business and scoped outlet, rejected
-- status only, and exposes no expected cash, variance or other staff
-- data). Its 0093 body still asserted pos.cashup and the registry agreed,
-- so a default cashier's refresh failed after the shift state had loaded.
-- Align both to pos.view, exactly like cashup.mine (0211). Elevated
-- review paths (cashup.pending, proof, review, reopen) keep their
-- existing capabilities untouched.

CREATE OR REPLACE FUNCTION bar_local.query_cashup_returned_mine(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_outlet uuid;
  v_limit integer;
  v_cursor uuid;
  v_data jsonb;
  v_has_more boolean := false;
  v_next text;
  v_watermark bigint;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.view');
  v_outlet := bar_local.query_outlet(v_ctx, v_filters);
  v_limit := bar_local.query_limit(v_filters);
  IF NULLIF(v_filters->>'cursor', '') IS NOT NULL THEN
    IF (v_filters->>'cursor') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The returned cash-up cursor is invalid. Refresh the list.');
    END IF;
    v_cursor := (v_filters->>'cursor')::uuid;
  END IF;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.shift_id), '[]'::jsonb) INTO v_data
    FROM (
      SELECT s.id AS shift_id, s.business_date, c.decision_reason AS review_notes, c.submitted_at
        FROM bar_local.cashups c
        JOIN bar_local.shifts s ON s.id = c.shift_id AND s.business_id = c.business_id AND s.outlet_id = c.outlet_id
       WHERE s.business_id = v_ctx.business_id AND s.outlet_id = v_outlet AND s.staff_id = v_ctx.staff_id
         AND c.status = 'rejected' AND (v_cursor IS NULL OR s.id > v_cursor)
       ORDER BY s.id LIMIT v_limit + 1
    ) x;
  IF jsonb_array_length(v_data) > v_limit THEN
    v_data := v_data - v_limit;
    v_has_more := true;
    v_next := v_data->-1->>'shift_id';
  END IF;
  RETURN jsonb_build_object('data', v_data,
    'pagination', jsonb_build_object('next_cursor', v_next, 'has_more', v_has_more),
    'snapshot_watermark', COALESCE(v_watermark, 0),
    'scope', jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_outlet,
      'actor_staff_id', v_ctx.staff_id, 'role', v_ctx.role, 'device_id', v_ctx.device_id),
    'as_of', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'complete', true, 'unavailable', '[]'::jsonb);
END;
$$;
ALTER FUNCTION bar_local.query_cashup_returned_mine(text, uuid, uuid, bigint, jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_cashup_returned_mine(text, uuid, uuid, bigint, jsonb) FROM PUBLIC, bar_local_runtime;

ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb)
  RENAME TO query_dispatch_before_returned_mine_view;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_returned_mine_view(text, uuid, uuid, bigint, text, jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint,
  p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF p_query = 'cashup.returned_mine' THEN
    RETURN bar_local.query_cashup_returned_mine(
      p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_filters);
  END IF;
  RETURN bar_local.query_dispatch_before_returned_mine_view(
    p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) TO bar_local_runtime;
