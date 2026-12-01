-- Historical recipe variance must be derived from the recipe frozen on each
-- sale line at the moment of sale, not from today's catalogue. The legacy
-- 0099 projection joined live product_recipes/product_recipe_lines, which
-- rewrites history whenever a recipe is edited. This layer replaces only
-- reports.recipe_variance and reports.preparation_loss_by_ingredient; every
-- other query is delegated unchanged through the existing dispatch chain.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_recipe_variance;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_recipe_variance(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint,
  p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  v_outlet uuid;
  v_limit integer;
  v_data jsonb := '[]'::jsonb;
  v_more boolean := false;
  v_next text;
  v_watermark bigint;
  v_scope jsonb;
  v_as_of text;
  v_from date;
  v_to date;
  v_cursor text;
  v_unsnapshotted integer;
BEGIN
  IF p_query NOT IN ('reports.recipe_variance','reports.preparation_loss_by_ingredient') THEN
    RETURN bar_local.query_dispatch_before_recipe_variance(
      p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;

  c := bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_feature('inventory_advanced');
  v_outlet := bar_local.query_outlet(c,COALESCE(p_filters,'{}'::jsonb));
  v_limit := bar_local.query_limit(COALESCE(p_filters,'{}'::jsonb),200,200);
  v_cursor := NULLIF(p_filters->>'cursor','');
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of := to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope := jsonb_build_object('business_id',c.business_id,'outlet_id',v_outlet,
    'actor_staff_id',c.staff_id,'role',c.role,'device_id',c.device_id);
  v_from := COALESCE(NULLIF(p_filters->>'from','')::date,bar_local.current_business_date()-7);
  v_to := COALESCE(NULLIF(p_filters->>'to','')::date,bar_local.current_business_date());
  IF v_to<v_from THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The report end date must be on or after the start date.');
  END IF;

  IF p_query='reports.recipe_variance' THEN
    PERFORM bar_local.assert_capability(c.capabilities,'inventory.view');
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.cursor_key),'[]'::jsonb) INTO v_data FROM (
      SELECT p.id::text AS cursor_key,p.id AS product_id,p.name AS inventory_item_name,p.unit,
        COALESCE(sb.quantity,0) AS current_stock,
        snap.theoretical AS theoretical_quantity,
        COALESCE(a.actual,0) AS actual_quantity,
        (COALESCE(snap.theoretical,0)-COALESCE(a.actual,0)) AS variance_quantity,
        round((COALESCE(snap.theoretical,0)-COALESCE(a.actual,0))*p.unit_cost,2) AS variance_value,
        CASE
          WHEN snap.theoretical IS NULL THEN 'unverified'
          WHEN snap.theoretical=0 THEN CASE WHEN COALESCE(a.actual,0)=0 THEN 'ok' ELSE 'watch' END
          WHEN abs(COALESCE(snap.theoretical,0)-COALESCE(a.actual,0))/greatest(abs(snap.theoretical),0.000001)>=0.15 THEN 'critical'
          WHEN abs(COALESCE(snap.theoretical,0)-COALESCE(a.actual,0))/greatest(abs(snap.theoretical),0.000001)>=0.08 THEN 'high'
          WHEN abs(COALESCE(snap.theoretical,0)-COALESCE(a.actual,0))/greatest(abs(snap.theoretical),0.000001)>=0.03 THEN 'watch'
          ELSE 'ok' END AS severity,
        p.unit_cost::text AS unit_cost,
        COALESCE(uns.unsnapshotted_lines,0) AS unsnapshotted_lines,
        COALESCE(snap.linked_recipes,'[]'::jsonb) AS linked_recipes,
        'sale_time_snapshot'::text AS recipe_basis
      FROM bar_local.products p
      JOIN (
        SELECT DISTINCT (line.value->>'ingredient_product_id')::uuid AS ingredient_product_id
          FROM bar_local.sale_lines sl
          JOIN bar_local.sales s ON s.id=sl.sale_id
          CROSS JOIN LATERAL jsonb_array_elements(COALESCE(sl.recipe_snapshot,'[]'::jsonb)) line(value)
         WHERE s.business_id=c.business_id AND s.outlet_id=v_outlet AND s.status='completed'
           AND s.business_date BETWEEN v_from AND v_to
           AND jsonb_typeof(sl.recipe_snapshot)='array' AND jsonb_array_length(sl.recipe_snapshot)>0
           AND line.value->>'ingredient_product_id' IS NOT NULL
        UNION
        SELECT m.product_id FROM bar_local.stock_movements m
         WHERE m.business_id=c.business_id AND m.outlet_id=v_outlet
           AND m.business_date BETWEEN v_from AND v_to AND m.delta<0 AND m.reason='sale.recipe.depletion'
      ) ing ON ing.ingredient_product_id=p.id
      LEFT JOIN bar_local.stock_balances sb
        ON sb.business_id=p.business_id AND sb.outlet_id=v_outlet AND sb.product_id=p.id
      LEFT JOIN LATERAL (
        SELECT sum((line.value->>'quantity_total')::numeric) AS theoretical,
               jsonb_agg(DISTINCT jsonb_build_object(
                 'recipe_name',sl.name_snapshot,'menu_item',sl.name_snapshot,
                 'sku',line.value->>'sku','ingredient_name',line.value->>'name')) AS linked_recipes
          FROM bar_local.sale_lines sl
          JOIN bar_local.sales s ON s.id=sl.sale_id
          CROSS JOIN LATERAL jsonb_array_elements(COALESCE(sl.recipe_snapshot,'[]'::jsonb)) line(value)
         WHERE s.business_id=c.business_id AND s.outlet_id=v_outlet AND s.status='completed'
           AND s.business_date BETWEEN v_from AND v_to
           AND (line.value->>'ingredient_product_id')::uuid=p.id
      ) snap ON true
      LEFT JOIN LATERAL (
        SELECT count(*) AS unsnapshotted_lines
          FROM bar_local.sale_lines sl
          JOIN bar_local.sales s ON s.id=sl.sale_id
         WHERE s.business_id=c.business_id AND s.outlet_id=v_outlet AND s.status='completed'
           AND s.business_date BETWEEN v_from AND v_to
           AND CASE WHEN jsonb_typeof(sl.recipe_snapshot)='array' THEN jsonb_array_length(sl.recipe_snapshot)=0 ELSE true END
           AND EXISTS (SELECT 1 FROM bar_local.product_recipes pr
                        WHERE pr.business_id=c.business_id AND pr.product_id=sl.product_id)
           AND EXISTS (SELECT 1 FROM bar_local.stock_movements m
                        WHERE m.operation_id=sl.operation_id AND m.business_id=c.business_id
                          AND m.outlet_id=v_outlet AND m.product_id=p.id
                          AND m.delta<0 AND m.reason='sale.recipe.depletion')
      ) uns ON true
      LEFT JOIN LATERAL (
        SELECT -sum(m.delta) AS actual FROM bar_local.stock_movements m
         WHERE m.business_id=c.business_id AND m.outlet_id=v_outlet AND m.product_id=p.id
           AND m.business_date BETWEEN v_from AND v_to AND m.delta<0 AND m.reason='sale.recipe.depletion'
      ) a ON true
      WHERE p.business_id=c.business_id AND p.track_stock
        AND (v_cursor IS NULL OR p.id::text>v_cursor)
      ORDER BY p.id LIMIT v_limit+1
    ) x;

    SELECT count(*) INTO v_unsnapshotted
      FROM bar_local.sale_lines sl
      JOIN bar_local.sales s ON s.id=sl.sale_id
     WHERE s.business_id=c.business_id AND s.outlet_id=v_outlet AND s.status='completed'
       AND s.business_date BETWEEN v_from AND v_to
       AND CASE WHEN jsonb_typeof(sl.recipe_snapshot)='array' THEN jsonb_array_length(sl.recipe_snapshot)=0 ELSE true END
       AND EXISTS (SELECT 1 FROM bar_local.product_recipes pr
                    WHERE pr.business_id=c.business_id AND pr.product_id=sl.product_id);
  ELSE
    PERFORM bar_local.assert_capability(c.capabilities,'inventory.view');
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.cursor_key),'[]'::jsonb) INTO v_data FROM (
      WITH loss AS (
        SELECT (line.value->>'ingredient_product_id')::uuid AS product_id,
               p.name AS inventory_item_name,p.unit,
               sum(COALESCE((line.value->>'quantity_per_unit')::numeric,0)*sl.returned_quantity) AS lost
          FROM bar_local.sale_lines sl
          JOIN bar_local.sales s ON s.id=sl.sale_id AND s.business_id=c.business_id AND s.outlet_id=v_outlet
            AND s.status IN ('voided','returned') AND s.business_date BETWEEN v_from AND v_to
          CROSS JOIN LATERAL jsonb_array_elements(COALESCE(sl.recipe_snapshot,'[]'::jsonb)) line(value)
          JOIN bar_local.products p ON p.id=(line.value->>'ingredient_product_id')::uuid
            AND p.business_id=c.business_id AND p.track_stock
         WHERE sl.returned_quantity>0
           AND line.value->>'ingredient_product_id' IS NOT NULL
           AND jsonb_typeof(sl.recipe_snapshot)='array' AND jsonb_array_length(sl.recipe_snapshot)>0
           AND NOT EXISTS (SELECT 1 FROM bar_local.stock_movements m
             WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id
               AND m.reason='sale.return.restock' AND m.reference LIKE s.id::text||':line:%')
         GROUP BY (line.value->>'ingredient_product_id')::uuid,p.name,p.unit
      ), usage AS (
        SELECT m.product_id,-sum(m.delta) AS total_used
          FROM bar_local.stock_movements m
         WHERE m.business_id=c.business_id AND m.outlet_id=v_outlet
           AND m.business_date BETWEEN v_from AND v_to AND m.delta<0 AND m.reason='sale.recipe.depletion'
         GROUP BY m.product_id
      )
      SELECT l.product_id::text AS cursor_key,l.inventory_item_name,l.unit,
        round(l.lost,6) AS preparation_loss_quantity,
        COALESCE(u.total_used,0) AS total_recipe_quantity,
        CASE WHEN COALESCE(u.total_used,0)>0 THEN round(l.lost*100/u.total_used,2) ELSE 0 END AS loss_percentage,
        'sale_time_snapshot'::text AS recipe_basis
      FROM loss l LEFT JOIN usage u ON u.product_id=l.product_id
      WHERE (v_cursor IS NULL OR l.product_id::text>v_cursor)
      ORDER BY l.product_id LIMIT v_limit+1
    ) x;
  END IF;

  IF jsonb_array_length(v_data)>v_limit THEN
    v_data:=v_data-v_limit; v_more:=true; v_next:=v_data->-1->>'cursor_key';
  END IF;
  RETURN jsonb_build_object('data',v_data,'pagination',jsonb_build_object('has_more',v_more,'next_cursor',v_next),
    'snapshot_watermark',COALESCE(v_watermark,0),'scope',v_scope,'as_of',v_as_of,'complete',true,'unavailable','[]'::jsonb,
    'recipe_basis','sale_time_snapshot','unsnapshotted_sale_lines',COALESCE(v_unsnapshotted,0));
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
