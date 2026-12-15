-- R15 ordering alignment: 0253's page selection and next-page predicate
-- used the normalized tuple (business_date, COALESCE(receipt_series,''),
-- receipt_number, id), but the outer jsonb_agg re-ordered rows by the RAW
-- receipt_series. In PostgreSQL DESC defaults to NULLS FIRST, so a
-- null-series row on a page jumped ahead of lettered series instead of
-- sorting as '' (last), and the rows a client received were not in the
-- tuple order the cursor promises. Restate query_sales_list with the
-- identical normalized tuple in the aggregate ordering too. No other
-- behavior changes (filters, legacy numeric cursor, envelope unchanged).

CREATE OR REPLACE FUNCTION bar_local.query_sales_list(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_limit integer;
  v_cursor text := NULLIF(v_filters->>'cursor', '');
  v_cursor_date date;
  v_cursor_series text;
  v_cursor_number bigint;
  v_cursor_id uuid;
  v_legacy_number bigint;
  v_data jsonb;
  v_has_more boolean := false;
  v_next text;
  v_watermark bigint;
  v_scope jsonb;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.reports');
  v_limit := bar_local.query_limit(v_filters);
  IF v_cursor IS NOT NULL AND v_cursor !~ '^[0-9]+$' THEN
    IF v_cursor !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}\|[^|]*\|[0-9]+\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The sales cursor is invalid. Refresh the report.');
    END IF;
    v_cursor_date := split_part(v_cursor, '|', 1)::date;
    v_cursor_series := split_part(v_cursor, '|', 2);
    v_cursor_number := split_part(v_cursor, '|', 3)::bigint;
    v_cursor_id := split_part(v_cursor, '|', 4)::uuid;
  ELSIF v_cursor IS NOT NULL THEN
    v_legacy_number := v_cursor::bigint;
  END IF;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_scope := jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_ctx.outlet_id,
    'actor_staff_id', v_ctx.staff_id, 'role', v_ctx.role, 'device_id', v_ctx.device_id);

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.business_date DESC, COALESCE(x.receipt_series, '') DESC, x.receipt_number DESC, x.id DESC), '[]'::jsonb)
    INTO v_data
    FROM (SELECT s.id, s.receipt_number, s.receipt_series, s.business_date, s.status, s.subtotal,
                 s.discount, s.tax, s.tip, s.total, s.created_at, s.original_sale_id, s.actor_staff_id,
                 (SELECT COALESCE(jsonb_agg(jsonb_build_object('method', t.method, 'amount', t.amount)), '[]'::jsonb)
                    FROM bar_local.sale_tenders t WHERE t.sale_id = s.id) AS tenders
            FROM bar_local.sales s
           WHERE s.business_id = v_ctx.business_id AND s.outlet_id = v_ctx.outlet_id
             AND s.business_date >= COALESCE(NULLIF(v_filters->>'from', '')::date, bar_local.current_business_date() - 6)
             AND s.business_date <= COALESCE(NULLIF(v_filters->>'to', '')::date, bar_local.current_business_date())
             AND (v_cursor_id IS NULL OR (s.business_date, COALESCE(s.receipt_series, ''), s.receipt_number, s.id)
                    < (v_cursor_date, v_cursor_series, v_cursor_number, v_cursor_id))
             AND (v_legacy_number IS NULL OR s.receipt_number < v_legacy_number)
           ORDER BY s.business_date DESC, COALESCE(s.receipt_series, '') DESC, s.receipt_number DESC, s.id DESC
           LIMIT v_limit + 1) x;
  IF jsonb_array_length(v_data) > v_limit THEN
    v_data := v_data - v_limit;
    v_has_more := true;
    v_next := (v_data->-1->>'business_date') || '|' || COALESCE(v_data->-1->>'receipt_series', '')
      || '|' || (v_data->-1->>'receipt_number') || '|' || (v_data->-1->>'id');
  END IF;
  RETURN jsonb_build_object('data', COALESCE(v_data, '[]'::jsonb),
    'pagination', jsonb_build_object('next_cursor', v_next, 'has_more', v_has_more),
    'snapshot_watermark', v_watermark, 'scope', v_scope,
    'as_of', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'complete', true, 'unavailable', '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_sales_list(text, uuid, uuid, bigint, jsonb) FROM PUBLIC, bar_local_runtime;
