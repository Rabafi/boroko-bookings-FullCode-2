-- Uninstalled, read-only candidate. Immediate, fully evidenced recipe sales only.
-- Returns raw product cost for review. It does not allocate posted cents.
CREATE FUNCTION bar_local.next36_recipe_sale_raw_evidence(p_business uuid,p_outlet uuid,p_journal uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  s bar_local.sales%ROWTYPE;
  posted numeric; inventory numeric; revenue numeric; balance numeric;
  cost_n integer; inventory_n integer; typed boolean; result jsonb; raw_total numeric; revenue_total numeric;
BEGIN
  SELECT sale.* INTO s FROM bar_local.journal_entries j
  JOIN bar_local.sales sale ON sale.id=j.source_id
  JOIN bar_local.operations op ON op.operation_id=j.operation_id AND op.business_id=p_business
    AND op.outlet_id=p_outlet AND op.status='committed'
  WHERE j.id=p_journal AND j.business_id=p_business AND j.source_type='sale'
    AND sale.business_id=p_business AND sale.outlet_id=p_outlet AND sale.original_sale_id IS NULL
    AND sale.operation_id=j.operation_id AND sale.business_date=j.entry_date
    AND EXISTS (SELECT 1 FROM bar_local.source_gl_postings g WHERE g.business_id=p_business
      AND g.outlet_id=p_outlet AND g.source_type='sale' AND g.source_id=sale.id
      AND g.operation_id=j.operation_id AND g.journal_entry_id=j.id AND g.business_date=j.entry_date);
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT sum(l.debit-l.credit),
    sum(l.debit-l.credit) FILTER (WHERE l.description='Cost of goods sold' AND a.type='expense'),
    sum(l.credit-l.debit) FILTER (WHERE l.description='Inventory relieved' AND a.type='asset'),
    sum(l.credit-l.debit) FILTER (WHERE (l.description='Sales revenue' OR l.description LIKE 'Sales revenue: %') AND a.type='revenue'),
    count(*) FILTER (WHERE l.description='Cost of goods sold'),
    count(*) FILTER (WHERE l.description='Inventory relieved'),
    bool_and(CASE WHEN l.description='Cost of goods sold' THEN a.type='expense'
      WHEN l.description='Inventory relieved' THEN a.type='asset'
      WHEN l.description='Sales revenue' OR l.description LIKE 'Sales revenue: %' THEN a.type='revenue' ELSE true END)
  INTO balance,posted,inventory,revenue,cost_n,inventory_n,typed
  FROM bar_local.journal_lines l JOIN bar_local.accounting_accounts a ON a.code=l.account_code
  WHERE l.entry_id=p_journal;
  IF balance IS DISTINCT FROM 0 OR typed IS DISTINCT FROM true OR cost_n<>1 OR inventory_n<>1
    OR posted IS NULL OR posted<=0 OR posted IS DISTINCT FROM inventory OR revenue IS DISTINCT FROM s.subtotal
    OR bar_local.sale_source_cogs_amount(s.id,s.operation_id) IS DISTINCT FROM posted THEN RETURN NULL; END IF;

  -- Restrict to nonempty recipe-only lines. Old lines, tabs and mixed baskets
  -- need separate evidence and policy. Never infer ingredients from current recipes.
  IF NOT EXISTS (SELECT 1 FROM bar_local.sale_lines WHERE sale_id=s.id)
    OR EXISTS (SELECT 1 FROM bar_local.sale_lines WHERE sale_id=s.id AND
      (jsonb_typeof(recipe_snapshot) IS DISTINCT FROM 'array' OR quantity<=0
        OR line_subtotal<coalesce(line_discount,0) OR operation_id IS DISTINCT FROM s.operation_id))
    THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM bar_local.sale_lines WHERE sale_id=s.id AND jsonb_array_length(recipe_snapshot)=0)
    OR EXISTS (SELECT 1 FROM bar_local.stock_movements WHERE business_id=p_business AND outlet_id=p_outlet
      AND operation_id=s.operation_id AND reason='sale.depletion') THEN RETURN NULL; END IF;

  -- Every saved component must map to a normalized, immutable allocation group.
  IF EXISTS (
    SELECT 1 FROM bar_local.sale_lines sl CROSS JOIN LATERAL jsonb_array_elements(sl.recipe_snapshot) c
    WHERE sl.sale_id=s.id AND (c->>'recipe_component_id' IS NULL
      OR c->'allocation_evidence'->>'sale_line_id' IS DISTINCT FROM sl.id::text
      OR NOT EXISTS (SELECT 1 FROM bar_local.sale_recipe_lot_allocations a
        WHERE a.sale_line_id=sl.id AND a.sale_id=s.id AND a.recipe_component_id::text=c->>'recipe_component_id'
          AND a.stock_movement_id::text=c->'allocation_evidence'->>'stock_movement_id'
          AND a.operation_id::text=c->'allocation_evidence'->>'operation_id'))
  ) OR EXISTS (
    SELECT 1 FROM bar_local.sale_lines sl CROSS JOIN LATERAL jsonb_array_elements(sl.recipe_snapshot) c
    WHERE sl.sale_id=s.id GROUP BY sl.id,c->>'recipe_component_id' HAVING count(*)<>1
  ) OR EXISTS (
    SELECT 1 FROM bar_local.sale_recipe_lot_allocations a
    WHERE a.sale_id=s.id AND NOT EXISTS (SELECT 1 FROM bar_local.sale_lines sl
      CROSS JOIN LATERAL jsonb_array_elements(sl.recipe_snapshot) c
      WHERE sl.id=a.sale_line_id AND sl.sale_id=s.id AND c->>'recipe_component_id'=a.recipe_component_id::text)
  ) THEN RETURN NULL; END IF;

  -- Validate the complete quantity and provenance for each component.
  IF EXISTS (
    SELECT 1 FROM bar_local.sale_recipe_lot_allocations a
    JOIN bar_local.sale_lines sl ON sl.id=a.sale_line_id
    LEFT JOIN bar_local.stock_movements m ON m.id=a.stock_movement_id
    LEFT JOIN bar_local.stock_lot_events e ON e.id=a.stock_lot_event_id
    LEFT JOIN bar_local.stock_lots lot ON lot.id=a.lot_id
    LEFT JOIN bar_local.stock_movements origin ON origin.id=lot.origin_movement_id
    WHERE a.sale_id=s.id AND (a.business_id IS DISTINCT FROM p_business OR a.outlet_id IS DISTINCT FROM p_outlet
      OR a.sale_operation_id IS DISTINCT FROM s.operation_id OR a.operation_id IS DISTINCT FROM s.operation_id
      OR sl.sale_id IS DISTINCT FROM s.id OR m.business_id IS DISTINCT FROM p_business OR m.outlet_id IS DISTINCT FROM p_outlet
      OR m.operation_id IS DISTINCT FROM s.operation_id OR m.reason IS DISTINCT FROM 'sale.recipe.depletion'
      OR m.reference IS DISTINCT FROM sl.product_id::text OR m.product_id IS DISTINCT FROM a.ingredient_product_id
      OR m.delta IS DISTINCT FROM -a.component_expected_quantity OR m.unit_cost IS DISTINCT FROM a.component_frozen_unit_cost
      OR e.event_kind IS DISTINCT FROM 'allocate' OR e.stock_movement_id IS DISTINCT FROM m.id
      OR e.lot_id IS DISTINCT FROM lot.id OR e.business_id IS DISTINCT FROM p_business OR e.outlet_id IS DISTINCT FROM p_outlet
      OR e.product_id IS DISTINCT FROM a.ingredient_product_id OR e.delta_quantity IS DISTINCT FROM -a.allocated_quantity
      OR lot.business_id IS DISTINCT FROM p_business OR lot.outlet_id IS DISTINCT FROM p_outlet
      OR lot.product_id IS DISTINCT FROM a.ingredient_product_id OR origin.business_id IS DISTINCT FROM p_business
      OR origin.outlet_id IS DISTINCT FROM p_outlet OR origin.product_id IS DISTINCT FROM a.ingredient_product_id
      OR origin.unit_cost IS NULL OR origin.unit_cost<0 OR origin.unit_cost IS DISTINCT FROM a.component_frozen_unit_cost
      OR a.allocated_frozen_cost IS DISTINCT FROM round(a.allocated_quantity*origin.unit_cost,6))
  ) OR EXISTS (
    SELECT 1 FROM bar_local.sale_recipe_lot_allocations WHERE sale_id=s.id
    GROUP BY sale_line_id,recipe_component_id
    HAVING min(component_expected_quantity)<>max(component_expected_quantity)
      OR sum(allocated_quantity)<>max(component_expected_quantity)
      OR count(DISTINCT stock_movement_id)<>1 OR min(component_frozen_cost)<>max(component_frozen_cost)
      OR round(sum(allocated_frozen_cost),6)<>max(component_frozen_cost)
  ) THEN RETURN NULL; END IF;

  WITH sold AS (
    SELECT product_id,min(name_snapshot) AS name,sum(line_subtotal-coalesce(line_discount,0)) AS revenue
    FROM bar_local.sale_lines WHERE sale_id=s.id GROUP BY product_id
  ), costs AS (
    SELECT sl.product_id,sum(a.allocated_quantity*origin.unit_cost) AS raw_cost
    FROM bar_local.sale_recipe_lot_allocations a JOIN bar_local.sale_lines sl ON sl.id=a.sale_line_id
    JOIN bar_local.stock_lots lot ON lot.id=a.lot_id JOIN bar_local.stock_movements origin ON origin.id=lot.origin_movement_id
    WHERE a.sale_id=s.id GROUP BY sl.product_id
  )
  SELECT jsonb_agg(jsonb_build_object('product_id',sold.product_id,'name',sold.name,
      'revenue',sold.revenue::text,'raw_cost',costs.raw_cost::text) ORDER BY sold.product_id),
    sum(costs.raw_cost),sum(sold.revenue)
  INTO result,raw_total,revenue_total FROM sold JOIN costs USING(product_id);
  IF result IS NULL OR round(raw_total,2) IS DISTINCT FROM posted OR revenue_total IS DISTINCT FROM revenue
    THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('basis','verified_recipe_sale_raw_v1','business_id',p_business,
    'outlet_id',p_outlet,'journal_id',p_journal,'sale_id',s.id,'operation_id',s.operation_id,'rows',result);
END;
$$;
ALTER FUNCTION bar_local.next36_recipe_sale_raw_evidence(uuid,uuid,uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.next36_recipe_sale_raw_evidence(uuid,uuid,uuid) FROM PUBLIC,bar_local_runtime;
