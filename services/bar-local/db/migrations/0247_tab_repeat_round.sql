-- W10 (repeat last round): committed tab.add operations already stamp
-- operation_id on every tab line they create, so addition provenance is
-- recorded transactionally by construction. This migration exposes it as a
-- scoped read (tab.provenance) and binds an optional previewed unit-price
-- list into tab.add: when a client previews a repeat round it may send
-- expected_unit_prices aligned with items; the wrapper delegates to the
-- existing cmd_tab_add body inside a sub-block and, on any price mismatch,
-- rolls the whole add back (lines, stock depletion, claim) and records a
-- definitive PRICE_CHANGED refusal. Absent expected_unit_prices keeps the
-- exact pre-0247 behaviour for every existing caller. Replays of committed
-- operations are never price-checked.

-- ---------------------------------------------------------------------------
-- tab.provenance: lines of one tab with their originating operation, whether
-- that operation was a committed tab.add, and its commit sequence (the
-- authoritative addition order). Lines created by split/merge carry those
-- operations' ids and are honestly reported as non-addition provenance.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION bar_local.query_tab_provenance(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_tab bar_local.tabs%ROWTYPE;
  v_watermark bigint;
  v_as_of text;
  v_scope jsonb;
  v_data jsonb;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.view');
  SELECT * INTO v_tab FROM bar_local.tabs
   WHERE id = NULLIF(v_filters->>'tab_id', '')::uuid
     AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('TAB_NOT_FOUND', 'The tab could not be found in this outlet.');
  END IF;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope := jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_ctx.outlet_id,
    'actor_staff_id', v_ctx.staff_id, 'role', v_ctx.role, 'device_id', v_ctx.device_id);
  SELECT jsonb_build_object(
    'tab_id', v_tab.id, 'version', v_tab.version, 'status', v_tab.status,
    'lines', COALESCE((SELECT jsonb_agg(row_to_json(x)::jsonb ORDER BY x.line_number) FROM (
      SELECT tl.id AS tab_line_id, tl.line_number, tl.product_id, tl.quantity, tl.status,
             tl.unit_price, tl.notes, tl.modifier_snapshot, tl.operation_id,
             (o.operation_id IS NOT NULL AND o.command = 'tab.add' AND o.status = 'committed') AS is_tab_add,
             o.commit_sequence AS addition_commit_sequence,
             o.result->>'tab_id' AS operation_tab_id,
             (SELECT count(*) FROM bar_local.tab_lines all_l
               WHERE all_l.operation_id = tl.operation_id) AS operation_line_count
        FROM bar_local.tab_lines tl
        LEFT JOIN bar_local.operations o ON o.operation_id = tl.operation_id
       WHERE tl.tab_id = v_tab.id) x), '[]'::jsonb))
    INTO v_data;
  RETURN jsonb_build_object('data', v_data,
    'pagination', jsonb_build_object('next_cursor', NULL, 'has_more', false),
    'snapshot_watermark', COALESCE(v_watermark, 0), 'scope', v_scope, 'as_of', v_as_of,
    'complete', true, 'unavailable', '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_tab_provenance(text, uuid, uuid, bigint, jsonb) FROM PUBLIC, bar_local_runtime;

ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb)
  RENAME TO query_dispatch_before_tab_provenance;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_tab_provenance(text, uuid, uuid, bigint, text, jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint,
  p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF p_query = 'tab.provenance' THEN
    RETURN bar_local.query_tab_provenance(
      p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_filters);
  END IF;
  RETURN bar_local.query_dispatch_before_tab_provenance(
    p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) TO bar_local_runtime;

-- ---------------------------------------------------------------------------
-- Price-bound tab.add wrapper. The 0020 body is renamed, not restated; the
-- wrapper delegates inside a sub-block so a price mismatch rolls back the
-- delegate's lines, stock depletion and operation claim atomically, then
-- records a definitive refusal row (same op id replays as refused).
-- ---------------------------------------------------------------------------
ALTER FUNCTION bar_local.cmd_tab_add(text, uuid, jsonb, text, text)
  RENAME TO cmd_tab_add_before_price_binding;
REVOKE ALL ON FUNCTION bar_local.cmd_tab_add_before_price_binding(text, uuid, jsonb, text, text)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_tab_add(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_payload jsonb := p_envelope->'payload';
  v_result jsonb;
  v_expected jsonb;
  v_lines jsonb;
  v_count integer;
  v_i integer;
  v_code text;
  v_message text;
  v_ctx bar_local.session_context;
  v_error jsonb;
BEGIN
  BEGIN
    v_result := bar_local.cmd_tab_add_before_price_binding(
      p_token_hash, p_device_id, p_envelope, p_payload_hash, p_approval_hash);
    IF COALESCE(v_result->>'ok', 'false') = 'true'
       AND COALESCE(v_result->>'replayed', 'false') <> 'true'
       AND v_payload ? 'expected_unit_prices' THEN
      v_expected := v_payload->'expected_unit_prices';
      v_lines := COALESCE(v_result->'result'->'lines', '[]'::jsonb);
      v_count := jsonb_array_length(v_lines);
      IF jsonb_typeof(v_expected) IS DISTINCT FROM 'array'
         OR jsonb_array_length(v_expected) <> v_count THEN
        PERFORM bar_local.raise_business('PRICE_CHANGED',
          'The previewed prices no longer match. Review the updated prices before adding these lines.');
      END IF;
      FOR v_i IN 0 .. v_count - 1 LOOP
        IF (v_lines->v_i->>'unit_price')::numeric <> (v_expected->>v_i)::numeric THEN
          PERFORM bar_local.raise_business('PRICE_CHANGED',
            'The previewed prices no longer match. Review the updated prices before adding these lines.');
        END IF;
      END LOOP;
    END IF;
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    IF v_code <> 'PRICE_CHANGED' THEN RAISE; END IF;
    -- The sub-block rollback removed the delegate's claim row; recreate the
    -- operation shell from the verified session so the refusal is durable
    -- and a same-id retry replays the refusal instead of re-adding lines.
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
GRANT EXECUTE ON FUNCTION bar_local.cmd_tab_add(text, uuid, jsonb, text, text) TO bar_local_runtime;
