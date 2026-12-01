-- Keep recipe variance cost reporting tied to the immutable evidence recorded
-- at sale time. Never value an old sale with today's products.unit_cost.
-- The actual-use column is the posted recipe-depletion ledger for completed
-- sales. It is not a physical stocktake or an independent measure of waste.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_recipe_variance_cost;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_recipe_variance_cost(text,uuid,uuid,bigint,text,jsonb)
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
  v_unsnapshotted integer := 0;
  v_unvalued_preparation integer := 0;
BEGIN
  IF p_query NOT IN ('reports.recipe_variance','reports.preparation_loss') THEN
    RETURN bar_local.query_dispatch_before_recipe_variance_cost(
      p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;

  c := bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_feature('inventory_advanced');
  PERFORM bar_local.assert_capability(c.capabilities,'inventory.view');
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
  WITH completed_sales AS (
    SELECT sl.id AS sale_line_id, sl.sale_id, sl.operation_id, sl.product_id AS sold_product_id,
      sl.name_snapshot, sl.recipe_snapshot, s.business_id, s.outlet_id, s.business_date
    FROM bar_local.sale_lines sl
    JOIN bar_local.sales s ON s.id=sl.sale_id
    WHERE s.business_id=c.business_id AND s.outlet_id=v_outlet AND s.status='completed'
      AND s.business_date BETWEEN v_from AND v_to
  ), completed_operations AS (
    SELECT DISTINCT business_id,outlet_id,business_date,operation_id FROM completed_sales
  ), recipe_lines AS (
    SELECT cs.business_id,cs.outlet_id,cs.business_date,cs.operation_id,cs.sale_line_id,
      cs.name_snapshot AS recipe_name,
      (line.value->>'ingredient_product_id')::uuid AS ingredient_product_id,
      line.value->>'sku' AS sku, line.value->>'name' AS ingredient_name,
      CASE WHEN COALESCE(line.value->>'quantity_total','') ~ '^[0-9]+([.][0-9]+)?$'
        THEN (line.value->>'quantity_total')::numeric END AS quantity_total,
      CASE WHEN COALESCE(line.value->>'unit_cost','') ~ '^[0-9]+([.][0-9]+)?$'
        THEN (line.value->>'unit_cost')::numeric END AS frozen_unit_cost,
      CASE WHEN COALESCE(line.value->>'line_cost','') ~ '^[0-9]+([.][0-9]+)?$'
        THEN (line.value->>'line_cost')::numeric END AS frozen_line_cost
    FROM completed_sales cs
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(cs.recipe_snapshot)='array' THEN cs.recipe_snapshot ELSE '[]'::jsonb END
    ) line(value)
    WHERE line.value->>'ingredient_product_id' IS NOT NULL
      AND line.value->>'ingredient_product_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  ), expected_by_operation AS (
    SELECT business_id,outlet_id,business_date,operation_id,ingredient_product_id AS product_id,
      sum(quantity_total) AS expected_quantity,
      sum(frozen_line_cost) AS expected_cost,
      count(*)::integer AS snapshot_lines,
      count(*) FILTER (WHERE quantity_total IS NULL OR frozen_unit_cost IS NULL OR frozen_line_cost IS NULL)::integer AS missing_snapshot_costs,
      jsonb_agg(DISTINCT jsonb_build_object(
        'recipe_name',recipe_name,'menu_item',recipe_name,'sku',sku,'ingredient_name',ingredient_name
      )) AS linked_recipes
    FROM recipe_lines
    GROUP BY business_id,outlet_id,business_date,operation_id,ingredient_product_id
  ), recorded_by_operation AS (
    SELECT m.business_id,m.outlet_id,m.business_date,m.operation_id,m.product_id,
      -sum(m.delta) AS actual_quantity,
      sum((-m.delta)*m.unit_cost) AS actual_cost,
      count(*)::integer AS movement_count,
      count(*) FILTER (WHERE m.unit_cost IS NULL)::integer AS missing_movement_costs
    FROM bar_local.stock_movements m
    JOIN completed_operations op ON op.business_id=m.business_id AND op.outlet_id=m.outlet_id
      AND op.business_date=m.business_date AND op.operation_id=m.operation_id
    WHERE m.business_id=c.business_id AND m.outlet_id=v_outlet
      AND m.business_date BETWEEN v_from AND v_to AND m.delta<0
      AND m.reason='sale.recipe.depletion'
    GROUP BY m.business_id,m.outlet_id,m.business_date,m.operation_id,m.product_id
  ), recorded_by_product AS (
    SELECT product_id,sum(actual_quantity) AS actual_quantity,sum(actual_cost) AS actual_cost,
      sum(movement_count)::integer AS movement_count,sum(missing_movement_costs)::integer AS missing_movement_costs
    FROM recorded_by_operation GROUP BY product_id
  ), expected_by_product AS (
    SELECT e.product_id,sum(e.expected_quantity) AS theoretical,
      sum(e.expected_cost) AS expected_cost,sum(e.snapshot_lines)::integer AS snapshot_lines,
      sum(e.missing_snapshot_costs)::integer AS missing_snapshot_costs,
      count(*) FILTER (WHERE r.operation_id IS NULL OR
        round(r.actual_quantity,6) IS DISTINCT FROM round(e.expected_quantity,6))::integer AS mismatched_depletion_operations,
      jsonb_agg(DISTINCT linked.value) AS linked_recipes
    FROM expected_by_operation e
    LEFT JOIN recorded_by_operation r ON r.business_id=e.business_id AND r.outlet_id=e.outlet_id
      AND r.business_date=e.business_date AND r.operation_id=e.operation_id AND r.product_id=e.product_id
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(e.linked_recipes,'[]'::jsonb)) linked(value)
    GROUP BY e.product_id
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.cursor_key),'[]'::jsonb) INTO v_data FROM (
    SELECT p.id::text AS cursor_key,p.id AS product_id,p.name AS inventory_item_name,p.unit,
      COALESCE(sb.quantity,0) AS current_stock,
      snap.theoretical AS theoretical_quantity,
      COALESCE(actual.actual_quantity,0) AS actual_quantity,
      (COALESCE(snap.theoretical,0)-COALESCE(actual.actual_quantity,0)) AS variance_quantity,
      CASE WHEN COALESCE(snap.snapshot_lines,0)>0
          AND COALESCE(snap.missing_snapshot_costs,0)=0
          AND COALESCE(snap.mismatched_depletion_operations,0)=0
          AND COALESCE(unexpected.unexpected_depletion_operations,0)=0
          AND COALESCE(actual.missing_movement_costs,0)=0
          AND COALESCE(uns.unsnapshotted_lines,0)=0
          AND (COALESCE(actual.movement_count,0)>0 OR COALESCE(snap.theoretical,0)=0)
        THEN true ELSE false END AS cost_complete,
      CASE WHEN COALESCE(snap.snapshot_lines,0)>0
          AND COALESCE(snap.missing_snapshot_costs,0)=0
          AND COALESCE(snap.mismatched_depletion_operations,0)=0
          AND COALESCE(unexpected.unexpected_depletion_operations,0)=0
          AND COALESCE(actual.missing_movement_costs,0)=0
          AND COALESCE(uns.unsnapshotted_lines,0)=0
          AND (COALESCE(actual.movement_count,0)>0 OR COALESCE(snap.theoretical,0)=0)
        THEN round(COALESCE(snap.expected_cost,0)-COALESCE(actual.actual_cost,0),2)
        ELSE NULL END AS variance_value,
      CASE
        WHEN snap.theoretical IS NULL THEN 'unverified'
        WHEN snap.theoretical=0 THEN CASE WHEN COALESCE(actual.actual_quantity,0)=0 THEN 'ok' ELSE 'watch' END
        WHEN abs(COALESCE(snap.theoretical,0)-COALESCE(actual.actual_quantity,0))/greatest(abs(snap.theoretical),0.000001)>=0.15 THEN 'critical'
        WHEN abs(COALESCE(snap.theoretical,0)-COALESCE(actual.actual_quantity,0))/greatest(abs(snap.theoretical),0.000001)>=0.08 THEN 'high'
        WHEN abs(COALESCE(snap.theoretical,0)-COALESCE(actual.actual_quantity,0))/greatest(abs(snap.theoretical),0.000001)>=0.03 THEN 'watch'
        ELSE 'ok' END AS severity,
      CASE WHEN COALESCE(snap.snapshot_lines,0)>0
          AND COALESCE(snap.missing_snapshot_costs,0)=0
          AND COALESCE(snap.mismatched_depletion_operations,0)=0
          AND COALESCE(unexpected.unexpected_depletion_operations,0)=0
          AND COALESCE(actual.missing_movement_costs,0)=0
          AND COALESCE(uns.unsnapshotted_lines,0)=0
          AND (COALESCE(actual.movement_count,0)>0 OR COALESCE(snap.theoretical,0)=0)
        THEN round(snap.expected_cost/NULLIF(snap.theoretical,0),6)::text ELSE NULL END AS unit_cost,
      COALESCE(uns.unsnapshotted_lines,0) AS unsnapshotted_lines,
      COALESCE(snap.linked_recipes,'[]'::jsonb) AS linked_recipes,
      'sale_time_snapshot'::text AS recipe_basis
    FROM bar_local.products p
    JOIN (
      SELECT DISTINCT product_id FROM recorded_by_operation
      UNION
      SELECT DISTINCT product_id FROM expected_by_operation
    ) ing ON ing.product_id=p.id
    LEFT JOIN bar_local.stock_balances sb
      ON sb.business_id=p.business_id AND sb.outlet_id=v_outlet AND sb.product_id=p.id
    LEFT JOIN expected_by_product snap ON snap.product_id=p.id
    LEFT JOIN recorded_by_product actual ON actual.product_id=p.id
    LEFT JOIN LATERAL (
      SELECT count(*)::integer AS unexpected_depletion_operations
      FROM recorded_by_operation r
      WHERE r.product_id=p.id
        AND NOT EXISTS (SELECT 1 FROM expected_by_operation e
          WHERE e.business_id=r.business_id AND e.outlet_id=r.outlet_id
            AND e.business_date=r.business_date AND e.operation_id=r.operation_id AND e.product_id=r.product_id)
    ) unexpected ON true
    LEFT JOIN LATERAL (
      SELECT count(DISTINCT cs.sale_line_id)::integer AS unsnapshotted_lines
      FROM completed_sales cs
      WHERE CASE WHEN jsonb_typeof(cs.recipe_snapshot)='array' THEN jsonb_array_length(cs.recipe_snapshot)=0 ELSE true END
        AND (
          EXISTS (SELECT 1 FROM bar_local.product_recipes pr
            WHERE pr.business_id=c.business_id AND pr.product_id=cs.sold_product_id)
          OR EXISTS (SELECT 1 FROM bar_local.stock_movements m
            WHERE m.business_id=cs.business_id AND m.outlet_id=cs.outlet_id
              AND m.business_date=cs.business_date AND m.operation_id=cs.operation_id
              AND m.product_id=p.id AND m.reason='sale.recipe.depletion'
              AND m.reference=cs.sold_product_id::text)
        )
        AND EXISTS (SELECT 1 FROM recorded_by_operation r
          WHERE r.business_id=cs.business_id AND r.outlet_id=cs.outlet_id
            AND r.business_date=cs.business_date AND r.operation_id=cs.operation_id AND r.product_id=p.id)
    ) uns ON true
    WHERE p.business_id=c.business_id AND p.track_stock
      AND (v_cursor IS NULL OR p.id::text>v_cursor)
    ORDER BY p.id LIMIT v_limit+1
  ) x;

  SELECT count(*)::integer INTO v_unsnapshotted
  FROM bar_local.sale_lines sl
  JOIN bar_local.sales s ON s.id=sl.sale_id
  WHERE s.business_id=c.business_id AND s.outlet_id=v_outlet AND s.status='completed'
    AND s.business_date BETWEEN v_from AND v_to
    AND CASE WHEN jsonb_typeof(sl.recipe_snapshot)='array' THEN jsonb_array_length(sl.recipe_snapshot)=0 ELSE true END
    AND (
      EXISTS (SELECT 1 FROM bar_local.product_recipes pr
        WHERE pr.business_id=c.business_id AND pr.product_id=sl.product_id)
      OR EXISTS (SELECT 1 FROM bar_local.stock_movements m
        WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id
          AND m.business_date=s.business_date AND m.operation_id=sl.operation_id
          AND m.reason='sale.recipe.depletion' AND m.reference=sl.product_id::text)
    );
  ELSIF p_query='reports.preparation_loss' THEN
    SELECT count(DISTINCT sl.id)::integer INTO v_unvalued_preparation
    FROM bar_local.sales s
    JOIN bar_local.sale_lines sl ON sl.sale_id=s.id
    WHERE s.business_id=c.business_id AND s.outlet_id=v_outlet
      AND s.status IN ('voided','returned') AND s.business_date BETWEEN v_from AND v_to
      AND sl.returned_quantity>0
      AND NOT EXISTS (SELECT 1 FROM bar_local.stock_movements m
        WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id
          AND m.reason='sale.return.restock' AND m.reference LIKE s.id::text||':line:%')
      AND (
        (CASE WHEN jsonb_typeof(sl.recipe_snapshot)='array' THEN jsonb_array_length(sl.recipe_snapshot)=0 ELSE true END
          AND (
            EXISTS (SELECT 1 FROM bar_local.product_recipes pr
              WHERE pr.business_id=c.business_id AND pr.product_id=sl.product_id)
            OR EXISTS (SELECT 1 FROM bar_local.stock_movements m
              WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id
                AND m.business_date=s.business_date AND m.operation_id=sl.operation_id
                AND m.reason='sale.recipe.depletion' AND m.reference=sl.product_id::text)
          ))
        OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(sl.recipe_snapshot)='array' THEN sl.recipe_snapshot ELSE '[]'::jsonb END
          ) line(value)
          WHERE COALESCE(line.value->>'quantity_per_unit','') !~ '^[0-9]+([.][0-9]+)?$'
             OR COALESCE(line.value->>'unit_cost','') !~ '^[0-9]+([.][0-9]+)?$'
        )
      );

    WITH loss_lines AS (
      SELECT s.id AS sale_id,s.business_date,s.receipt_number,s.note,s.actor_staff_id,
        sl.id AS sale_line_id,sl.name_snapshot,sl.returned_quantity,
        CASE WHEN COALESCE(line.value->>'quantity_per_unit','') ~ '^[0-9]+([.][0-9]+)?$'
          THEN (line.value->>'quantity_per_unit')::numeric END AS quantity_per_unit,
        CASE WHEN COALESCE(line.value->>'unit_cost','') ~ '^[0-9]+([.][0-9]+)?$'
          THEN (line.value->>'unit_cost')::numeric END AS frozen_unit_cost
      FROM bar_local.sales s
      JOIN bar_local.sale_lines sl ON sl.sale_id=s.id
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(sl.recipe_snapshot)='array' THEN sl.recipe_snapshot ELSE '[]'::jsonb END
      ) line(value)
      WHERE s.business_id=c.business_id AND s.outlet_id=v_outlet
        AND s.status IN ('voided','returned') AND s.business_date BETWEEN v_from AND v_to
        AND sl.returned_quantity>0
        AND jsonb_typeof(sl.recipe_snapshot)='array' AND jsonb_array_length(sl.recipe_snapshot)>0
        AND NOT EXISTS (SELECT 1 FROM bar_local.stock_movements m
          WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id
            AND m.reason='sale.return.restock' AND m.reference LIKE s.id::text||':line:%')
    ), loss AS (
      SELECT ll.sale_id,ll.business_date,ll.receipt_number,ll.note,ll.actor_staff_id,
        string_agg(DISTINCT ll.name_snapshot,', ') AS item_names,
        count(*) FILTER (WHERE ll.quantity_per_unit IS NULL OR ll.frozen_unit_cost IS NULL)::integer AS missing_cost_lines,
        sum(ll.quantity_per_unit*ll.returned_quantity*ll.frozen_unit_cost) AS preparation_loss_cost
      FROM loss_lines ll
      GROUP BY ll.sale_id,ll.business_date,ll.receipt_number,ll.note,ll.actor_staff_id
    )
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.cursor_key),'[]'::jsonb) INTO v_data FROM (
      SELECT l.business_date::text||'|'||l.sale_id::text AS cursor_key,l.business_date,
        l.receipt_number::text AS receipt_number,NULL::text AS order_number,l.item_names,
        COALESCE(NULLIF(l.note,''),'Returned after preparation without restock') AS reason,
        COALESCE(st.display_name,'Unknown operator') AS operator_name,'Not recorded'::text AS approved_by_name,
        (l.missing_cost_lines=0) AS cost_complete,
        CASE WHEN l.missing_cost_lines=0 THEN round(l.preparation_loss_cost,2) ELSE NULL END AS preparation_loss_cost
      FROM loss l
      LEFT JOIN bar_local.staff st ON st.id=l.actor_staff_id AND st.business_id=c.business_id
      WHERE v_cursor IS NULL OR l.business_date::text||'|'||l.sale_id::text>v_cursor
      ORDER BY l.business_date,l.sale_id LIMIT v_limit+1
    ) x;
  END IF;

  IF jsonb_array_length(v_data)>v_limit THEN
    v_data:=v_data-v_limit; v_more:=true; v_next:=v_data->-1->>'cursor_key';
  END IF;
  RETURN jsonb_build_object('data',v_data,'pagination',jsonb_build_object('has_more',v_more,'next_cursor',v_next),
    'snapshot_watermark',COALESCE(v_watermark,0),'scope',v_scope,'as_of',v_as_of,'complete',true,'unavailable','[]'::jsonb,
    'recipe_basis','sale_time_snapshot','unsnapshotted_sale_lines',v_unsnapshotted,
    'preparation_loss_unvalued_lines',v_unvalued_preparation);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
