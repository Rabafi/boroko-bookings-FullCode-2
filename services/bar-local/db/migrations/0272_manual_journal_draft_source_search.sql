-- A2 successor: manual-journal draft search also matches the linked
-- source (source_id/source_type) and summaries carry both fields, so a
-- repair journal can be found from its POS receipt/source instead of
-- by copying the draft UUID. Restates the 0261 query function only;
-- dispatch head (0271 wrapper) and all other queries are unchanged.

CREATE OR REPLACE FUNCTION bar_local.query_accounting_manual_journal_drafts(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_outlet uuid;
  v_limit integer;
  v_status text := NULLIF(btrim(v_filters->>'status'), '');
  v_from date;
  v_to date;
  v_cursor_ts timestamptz;
  v_cursor_id uuid;
  v_cursor text := NULLIF(v_filters->>'cursor', '');
  v_data jsonb;
  v_has_more boolean := false;
  v_next text;
  v_watermark bigint;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'accounting.read');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  v_outlet := bar_local.query_outlet(v_ctx, v_filters);
  v_limit := bar_local.query_limit(v_filters);
  IF v_status IS NOT NULL AND v_status NOT IN ('submitted', 'approved', 'posted') THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The manual journal status filter must be submitted, approved or posted.');
  END IF;
  v_from := COALESCE(NULLIF(v_filters->>'from', '')::date, NULLIF(v_filters->>'entry_date_from', '')::date);
  v_to := COALESCE(NULLIF(v_filters->>'to', '')::date, NULLIF(v_filters->>'entry_date_to', '')::date);
  IF v_from IS NOT NULL AND v_to IS NOT NULL AND v_to < v_from THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The journal end date cannot be before its start date.');
  END IF;
  IF v_cursor IS NOT NULL THEN
    IF split_part(v_cursor, '|', 2) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The manual journal drafts cursor is invalid. Refresh the list.');
    END IF;
    BEGIN
      v_cursor_ts := split_part(v_cursor, '|', 1)::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The manual journal drafts cursor is invalid. Refresh the list.');
    END;
    v_cursor_id := split_part(v_cursor, '|', 2)::uuid;
  END IF;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC, x.id DESC), '[]'::jsonb)
    INTO v_data
    FROM (
      SELECT d.id, d.status, d.version,
             CASE WHEN d.payload->>'entry_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                  THEN (d.payload->>'entry_date')::date END AS entry_date,
             d.payload->>'description' AS description,
             d.payload->>'reference_number' AS reference_number,
             d.payload->>'evidence_ref' AS evidence_ref,
             NULLIF(d.payload->>'source_id', '') AS source_id,
             NULLIF(d.payload->>'source_type', '') AS source_type,
             d.created_by, d.approved_by, d.created_at
        FROM bar_local.manual_journal_drafts d
       WHERE d.business_id = v_ctx.business_id AND d.outlet_id = v_outlet
         AND ((v_status IS NOT NULL AND d.status = v_status)
              OR (v_status IS NULL AND d.status IN ('submitted', 'approved')))
         AND (v_from IS NULL OR (CASE WHEN d.payload->>'entry_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                                      THEN (d.payload->>'entry_date')::date END) >= v_from)
         AND (v_to IS NULL OR (CASE WHEN d.payload->>'entry_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                                    THEN (d.payload->>'entry_date')::date END) <= v_to)
         AND (NULLIF(btrim(v_filters->>'search'), '') IS NULL
              OR COALESCE(d.payload->>'reference_number', '') ILIKE ('%' || (v_filters->>'search') || '%')
              OR COALESCE(d.payload->>'evidence_ref', '') ILIKE ('%' || (v_filters->>'search') || '%')
              OR COALESCE(d.payload->>'description', '') ILIKE ('%' || (v_filters->>'search') || '%')
               OR COALESCE(d.payload->>'source_id', '') ILIKE ('%' || (v_filters->>'search') || '%')
               OR COALESCE(d.payload->>'source_type', '') ILIKE ('%' || (v_filters->>'search') || '%'))
         AND (v_cursor_ts IS NULL OR (d.created_at, d.id) < (v_cursor_ts, v_cursor_id))
       ORDER BY d.created_at DESC, d.id DESC
       LIMIT v_limit + 1
    ) x;
  IF jsonb_array_length(v_data) > v_limit THEN
    v_data := v_data - v_limit;
    v_has_more := true;
    v_next := (v_data->-1->>'created_at') || '|' || (v_data->-1->>'id');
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
ALTER FUNCTION bar_local.query_accounting_manual_journal_drafts(text, uuid, uuid, bigint, jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_accounting_manual_journal_drafts(text, uuid, uuid, bigint, jsonb) FROM PUBLIC, bar_local_runtime;
