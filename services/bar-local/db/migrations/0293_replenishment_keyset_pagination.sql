-- NEXT-35: keyset pages preserve the scoped replenishment snapshot.
-- The client rejects mixed watermarks, scope or planning windows.
CREATE OR REPLACE FUNCTION bar_local.query_stock_replenishment(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_outlet uuid;
  v_limit integer;
  v_horizon integer;
  v_today date;
  v_window_start date;
  v_window_end date;
  v_trading_days integer;
  v_inbound_state text;
  v_watermark bigint;
  v_as_of text;
  v_scope jsonb;
  v_data jsonb;
  v_has_more boolean := false;
  v_next text;
  v_cursor_id uuid;
  v_cursor_name text;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'inventory.view');
  v_outlet := bar_local.query_outlet(v_ctx, v_filters);
  v_limit := bar_local.query_limit(v_filters, 200, 500);
  v_horizon := LEAST(GREATEST(COALESCE(NULLIF(v_filters->>'horizon_days', '')::integer, 14), 1), 90);
  -- Resolve the last returned product in the same authorized business.
  -- The client rejects changed watermarks across pages, including renames.
  IF v_filters->>'cursor' IS NOT NULL THEN
    IF (v_filters->>'cursor') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid replenishment cursor.';
    END IF;
    v_cursor_id := (v_filters->>'cursor')::uuid;
    SELECT name INTO v_cursor_name FROM bar_local.products
     WHERE business_id = v_ctx.business_id AND id = v_cursor_id AND active AND track_stock;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Replenishment cursor is no longer available.';
    END IF;
  END IF;
  v_today := bar_local.current_business_date();
  v_window_end := v_today - 1;
  v_window_start := v_today - 28;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope := jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_outlet,
    'actor_staff_id', v_ctx.staff_id, 'role', v_ctx.role, 'device_id', v_ctx.device_id);

  SELECT count(DISTINCT business_date) INTO v_trading_days
    FROM bar_local.stock_movements
   WHERE business_id = v_ctx.business_id AND outlet_id = v_outlet
     AND business_date >= v_window_start AND business_date <= v_window_end
     AND reason IN ('sale.depletion', 'sale.recipe.depletion');

  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM bar_local.purchase_orders
     WHERE business_id = v_ctx.business_id AND outlet_id = v_outlet)
    THEN 'known' ELSE 'unknown' END INTO v_inbound_state;

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.name, x.product_id), '[]'::jsonb) INTO v_data
    FROM (SELECT p.id AS product_id, p.name, p.unit, p.reorder_level,
                 COALESCE(sb.quantity, 0) AS on_hand,
                 COALESCE(d.net_units, 0) AS net_demand_units,
                 COALESCE(d.positive_days, 0) AS positive_demand_days,
                 COALESCE(i.confirmed_units, 0) AS inbound_confirmed_units,
                 COALESCE(i.undated_units, 0) AS inbound_undated_units,
                 COALESCE(l.held_units, 0) AS held_units,
                 l.expiring_lots
            FROM bar_local.products p
            LEFT JOIN bar_local.stock_balances sb
              ON sb.business_id = p.business_id AND sb.outlet_id = v_outlet AND sb.product_id = p.id
            LEFT JOIN (
              SELECT product_id,
                     -sum(delta) AS net_units,
                     count(DISTINCT business_date) FILTER (
                       WHERE reason IN ('sale.depletion', 'sale.recipe.depletion')) AS positive_days
                FROM bar_local.stock_movements
               WHERE business_id = v_ctx.business_id AND outlet_id = v_outlet
                 AND business_date >= v_window_start AND business_date <= v_window_end
                 AND reason IN ('sale.depletion', 'sale.recipe.depletion', 'sale.return.restock')
               GROUP BY product_id
            ) d ON d.product_id = p.id
            LEFT JOIN (
              SELECT pol.product_id,
                     sum(pol.quantity_ordered - pol.quantity_received)
                       FILTER (WHERE po.expected_on IS NOT NULL AND po.expected_on <= v_today + v_horizon) AS confirmed_units,
                     sum(pol.quantity_ordered - pol.quantity_received)
                       FILTER (WHERE po.expected_on IS NULL OR po.expected_on > v_today + v_horizon) AS undated_units
                FROM bar_local.purchase_order_lines pol
                JOIN bar_local.purchase_orders po ON po.id = pol.purchase_order_id
               WHERE po.business_id = v_ctx.business_id AND po.outlet_id = v_outlet
                 AND po.status IN ('ordered', 'partially_received')
               GROUP BY pol.product_id
            ) i ON i.product_id = p.id
            LEFT JOIN (
              SELECT product_id,
                     sum(remaining_quantity) FILTER (WHERE NOT sale_eligible) AS held_units,
                     COALESCE(jsonb_agg(to_jsonb(lot) ORDER BY lot.expires_on, lot.id)
                       FILTER (WHERE lot.expires_on IS NOT NULL AND lot.expires_on > v_window_end
                                 AND lot.expires_on <= v_today + 30 AND lot.remaining_quantity > 0),
                       '[]'::jsonb) AS expiring_lots
                FROM (SELECT product_id, id, expires_on, remaining_quantity, sale_eligible
                        FROM bar_local.stock_lots
                       WHERE business_id = v_ctx.business_id AND outlet_id = v_outlet
                         AND remaining_quantity > 0
                     ORDER BY expires_on NULLS LAST, id) lot
               GROUP BY product_id
            ) l ON l.product_id = p.id
           WHERE p.business_id = v_ctx.business_id AND p.active AND p.track_stock
             AND (v_cursor_id IS NULL OR (p.name, p.id) > (v_cursor_name, v_cursor_id))
           ORDER BY p.name, p.id
           LIMIT v_limit + 1) x;
  IF jsonb_array_length(v_data) > v_limit THEN
    v_data := v_data - v_limit;
    v_has_more := true;
    v_next := v_data->-1->>'product_id';
  END IF;

  RETURN jsonb_build_object(
    'data', jsonb_build_object(
      'rows', v_data,
      'window_start', v_window_start,
      'window_end', v_window_end,
      'trading_days', v_trading_days,
      'horizon_days', v_horizon,
      'inbound_state', v_inbound_state,
      'as_of_date', v_today),
    'pagination', jsonb_build_object('next_cursor', v_next, 'has_more', v_has_more),
    'snapshot_watermark', COALESCE(v_watermark, 0), 'scope', v_scope, 'as_of', v_as_of,
    'complete', true, 'unavailable', '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION bar_local.query_stock_replenishment(text,uuid,uuid,bigint,jsonb) FROM PUBLIC, bar_local_runtime;
