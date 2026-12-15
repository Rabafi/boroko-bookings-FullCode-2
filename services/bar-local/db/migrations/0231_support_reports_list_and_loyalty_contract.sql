-- F34 (2026-12-13 audit): loyalty and support histories have broken read
-- contracts.
-- * loyalty.programs.list returned complete=true with no pagination object
--   and a scope missing 'role', so result validation rejected it outright.
--   The programme list is a single unpaginated page by contract (registry
--   accepts no filters): return the full scoped pagination object.
-- * support.reports.list was registered in both clients and called by the
--   Legacy admin/support screens, but no SQL branch implemented it
--   (QUERY_NOT_REGISTERED). Implement it scoped, settings.manage-gated,
--   cursor-paginated, with diagnostics/metadata re-redacted on read
--   (defence in depth for rows written before write-time redaction).
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
  v_count integer;
BEGIN
  v_definition := pg_get_functiondef(
    'bar_local.query_loyalty_programs_list(text,uuid,uuid,bigint)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  v_old := $old$    'scope', jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_ctx.outlet_id,
      'actor_staff_id', v_ctx.staff_id, 'device_id', v_ctx.device_id),$old$;
  v_new := $new$    'scope', jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_ctx.outlet_id,
      'actor_staff_id', v_ctx.staff_id, 'role', v_ctx.role, 'device_id', v_ctx.device_id),
    'pagination', jsonb_build_object('next_cursor', NULL, 'has_more', false),$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F34: loyalty scope anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.query_loyalty_programs_list(text,uuid,uuid,bigint) FROM PUBLIC, bar_local_runtime';
END;
$migration$;

CREATE OR REPLACE FUNCTION bar_local.query_support_reports_list(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_outlet uuid;
  v_limit integer;
  v_cursor text := NULLIF(v_filters->>'cursor', '');
  v_cursor_created timestamptz;
  v_cursor_id uuid;
  v_data jsonb;
  v_has_more boolean := false;
  v_next text;
  v_watermark bigint;
  v_as_of text;
  v_scope jsonb;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'settings.manage');
  v_outlet := bar_local.query_outlet(v_ctx, v_filters);
  v_limit := bar_local.query_limit(v_filters);
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope := jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_ctx.outlet_id,
    'actor_staff_id', v_ctx.staff_id, 'role', v_ctx.role, 'device_id', v_ctx.device_id);
  IF v_cursor IS NOT NULL THEN
    v_cursor_created := split_part(v_cursor, '|', 1)::timestamptz;
    v_cursor_id := split_part(v_cursor, '|', 2)::uuid;
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC, x.id DESC), '[]'::jsonb)
    INTO v_data
    FROM (SELECT sr.id, sr.business_id, sr.outlet_id, sr.submitted_by, sr.category, sr.severity,
                 sr.subject, sr.message,
                 bar_local.redact_support_json(sr.diagnostics, 0) AS diagnostics,
                 bar_local.redact_support_json(sr.metadata, 0) AS metadata,
                 sr.redaction_applied, sr.checksum, sr.status, sr.delivery_status,
                 sr.acknowledged_at, sr.acknowledged_by, sr.created_at, sr.updated_at
            FROM bar_local.support_reports sr
           WHERE sr.business_id = v_ctx.business_id AND sr.outlet_id = v_outlet
             AND (v_cursor_created IS NULL OR (sr.created_at, sr.id) < (v_cursor_created, v_cursor_id))
           ORDER BY sr.created_at DESC, sr.id DESC
           LIMIT v_limit + 1) x;
  IF jsonb_array_length(v_data) > v_limit THEN
    v_data := v_data - v_limit;
    v_has_more := true;
    v_next := (v_data->-1->>'created_at') || '|' || (v_data->-1->>'id');
  END IF;
  RETURN jsonb_build_object('data', v_data,
    'pagination', jsonb_build_object('next_cursor', v_next, 'has_more', v_has_more),
    'snapshot_watermark', COALESCE(v_watermark, 0), 'scope', v_scope, 'as_of', v_as_of,
    'complete', true, 'unavailable', '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_support_reports_list(text, uuid, uuid, bigint, jsonb) FROM PUBLIC, bar_local_runtime;

ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb)
  RENAME TO query_dispatch_before_support_reports_list;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_support_reports_list(text, uuid, uuid, bigint, text, jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint,
  p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF p_query = 'support.reports.list' THEN
    RETURN bar_local.query_support_reports_list(
      p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_filters);
  END IF;
  RETURN bar_local.query_dispatch_before_support_reports_list(
    p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) TO bar_local_runtime;
