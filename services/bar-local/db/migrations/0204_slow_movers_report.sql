-- Slow movers: stocked products with no sale in the window (default 14 days).
-- Read-only and scope-checked. Last-sold comes from immutable sale_lines, never
-- from a cache or an estimate.
CREATE OR REPLACE FUNCTION bar_local.slow_movers_report(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_outlet uuid;
  v_days integer;
  v_data jsonb;
  v_watermark bigint;
  v_as_of text;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.reports');
  v_outlet := bar_local.query_outlet(v_ctx, COALESCE(p_filters, '{}'::jsonb));
  v_days := GREATEST(1, LEAST(COALESCE((p_filters->>'days')::integer, 14), 365));
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');

  WITH scoped AS (
    SELECT p.id AS product_id, p.sku, p.name, p.category,
           COALESCE((SELECT b.quantity FROM bar_local.stock_balances b
                      WHERE b.business_id = p.business_id AND b.outlet_id = v_outlet AND b.product_id = p.id), 0) AS on_hand,
           (SELECT max(s.created_at) FROM bar_local.sale_lines sl
              JOIN bar_local.sales s ON s.id = sl.sale_id
             WHERE s.business_id = p.business_id AND s.outlet_id = v_outlet
               AND sl.product_id = p.id AND s.status IN ('completed', 'returned')) AS last_sold_at
      FROM bar_local.products p
     WHERE p.business_id = v_ctx.business_id AND COALESCE(p.active, true)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'product_id', product_id, 'sku', sku, 'name', name, 'category', category,
      'on_hand', on_hand, 'last_sold_at', last_sold_at)
    ORDER BY COALESCE(last_sold_at, 'epoch'::timestamptz), name), '[]'::jsonb)
    INTO v_data
    FROM scoped
   WHERE on_hand > 0 AND (last_sold_at IS NULL OR last_sold_at < now() - make_interval(days => v_days));

  RETURN jsonb_build_object(
    'data', v_data,
    'pagination', jsonb_build_object('next_cursor', NULL, 'has_more', false),
    'snapshot_watermark', v_watermark,
    'scope', jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_outlet,
      'actor_staff_id', v_ctx.staff_id, 'role', v_ctx.role, 'device_id', v_ctx.device_id),
    'as_of', v_as_of, 'complete', true, 'unavailable', '[]'::jsonb,
    'days', v_days,
    'basis', 'stocked products with no sale in the window; last sale from immutable sale_lines');
END;
$$;
ALTER FUNCTION bar_local.slow_movers_report(text, uuid, uuid, bigint, jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.slow_movers_report(text, uuid, uuid, bigint, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.slow_movers_report(text, uuid, uuid, bigint, jsonb) TO bar_local_runtime;

ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) RENAME TO query_dispatch_before_slow_movers;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_slow_movers(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF p_query IS DISTINCT FROM 'reports.slow_movers' THEN
    RETURN bar_local.query_dispatch_before_slow_movers(p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
  END IF;
  RETURN bar_local.slow_movers_report(p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_filters);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) TO bar_local_runtime;
