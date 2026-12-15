-- Recipe variance already includes every completed sale-line snapshot. For
-- approved comps, reconcile those expectations only against the immutable
-- comp-to-stock-movement links written by sale.comp, and exclude those same
-- operations from the generic movement branch so the quantities are counted
-- once. Missing or inconsistent comp approval/movement evidence blocks this
-- report instead of presenting incomplete depletion as zero.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
  v_target regprocedure;
BEGIN
  v_old:=$old$  IF p_query='reports.recipe_variance' THEN
  WITH completed_sales AS ($old$;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
       WHERE n.nspname='bar_local' AND p.proname LIKE 'query_dispatch%'
         AND strpos(pg_get_functiondef(p.oid), v_old) > 0) <> 1 THEN
    RAISE EXCEPTION 'Recipe variance query branch changed; expected exactly one dispatch function';
  END IF;
  SELECT p.oid::regprocedure INTO v_target
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='bar_local' AND p.proname LIKE 'query_dispatch%'
     AND strpos(pg_get_functiondef(p.oid), v_old) > 0;
  v_definition:=pg_get_functiondef(v_target);
  v_new:=$new$  IF p_query='reports.recipe_variance' THEN
    IF EXISTS (
      SELECT 1
        FROM bar_local.sales s
        JOIN bar_local.operations op ON op.operation_id=s.operation_id
         AND op.business_id=s.business_id AND op.outlet_id=s.outlet_id
        LEFT JOIN bar_local.sale_comps comp ON comp.sale_id=s.id
         AND comp.business_id=s.business_id AND comp.outlet_id=s.outlet_id
        LEFT JOIN bar_local.sale_lines line ON line.id=comp.sale_line_id
         AND line.sale_id=s.id AND line.operation_id=s.operation_id
         AND line.product_id=comp.product_id
        LEFT JOIN bar_local.approvals approval ON approval.id=comp.approval_id
         AND approval.business_id=s.business_id AND approval.outlet_id=s.outlet_id
       WHERE s.business_id=c.business_id AND s.outlet_id=v_outlet
         AND s.status='completed' AND s.business_date BETWEEN v_from AND v_to
         AND op.command='sale.comp' AND op.status='committed'
         AND (comp.id IS NULL
           OR comp.operation_id IS DISTINCT FROM s.operation_id
           OR comp.actor_staff_id IS DISTINCT FROM s.actor_staff_id
           OR comp.approved_by_staff_id IS NULL
           OR comp.approved_by_staff_id=comp.actor_staff_id
           OR comp.tax_removed IS DISTINCT FROM true
           OR comp.tax_config_version<1
           OR comp.reason IS NULL OR length(btrim(comp.reason))=0
           OR line.id IS NULL
           OR (SELECT count(*) FROM bar_local.sale_lines all_lines
                WHERE all_lines.sale_id=s.id AND all_lines.operation_id=s.operation_id)<>1
           OR (SELECT count(*) FROM bar_local.sale_tenders tender
                WHERE tender.sale_id=s.id AND tender.business_id=s.business_id
                  AND tender.outlet_id=s.outlet_id)<>0
           OR s.subtotal IS DISTINCT FROM 0::numeric
           OR s.discount IS DISTINCT FROM comp.menu_value_discount
           OR s.tax IS DISTINCT FROM 0::numeric
           OR s.tip IS DISTINCT FROM 0::numeric
           OR s.total IS DISTINCT FROM 0::numeric
           OR line.line_tax IS DISTINCT FROM 0::numeric
           OR line.line_total IS DISTINCT FROM 0::numeric
           OR line.gross_subtotal IS DISTINCT FROM comp.menu_value_discount
           OR line.gross_discount IS DISTINCT FROM comp.menu_value_discount
           OR line.line_discount IS DISTINCT FROM comp.menu_value_discount
           OR comp.menu_value_discount<=0
           OR approval.id IS NULL
           OR approval.capability IS DISTINCT FROM 'pos.discount'
           OR approval.target_type IS DISTINCT FROM 'sale_comp'
           OR approval.target_id IS DISTINCT FROM s.operation_id
           OR approval.approved_by IS DISTINCT FROM comp.approved_by_staff_id
           OR approval.approved_by=comp.actor_staff_id
           OR approval.consumed_at IS NULL)
    ) OR EXISTS (
      SELECT 1
        FROM bar_local.sale_comps comp
        JOIN bar_local.sales s ON s.id=comp.sale_id
         AND s.business_id=comp.business_id AND s.outlet_id=comp.outlet_id
         AND s.operation_id=comp.operation_id
        LEFT JOIN bar_local.operations op ON op.operation_id=comp.operation_id
         AND op.business_id=comp.business_id AND op.outlet_id=comp.outlet_id
       WHERE comp.business_id=c.business_id AND comp.outlet_id=v_outlet
         AND s.status='completed' AND s.business_date BETWEEN v_from AND v_to
         AND (op.operation_id IS NULL OR op.command IS DISTINCT FROM 'sale.comp'
           OR op.status IS DISTINCT FROM 'committed')
    ) THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A complimentary sale or its independent approval is incomplete. Refresh and reconcile it before using recipe variance.');
    END IF;

    -- Migration 0179 snapshots all stock movements for the exact comp
    -- operation. Verify both directions and the frozen movement values before
    -- using those links as the comp branch of the variance report.
    IF EXISTS (
      SELECT 1
        FROM bar_local.sale_comps comp
        JOIN bar_local.sales sale ON sale.id=comp.sale_id
         AND sale.business_id=comp.business_id AND sale.outlet_id=comp.outlet_id
         AND sale.operation_id=comp.operation_id
        JOIN bar_local.sale_comp_stock_movements linked ON linked.comp_id=comp.id
         AND linked.business_id=comp.business_id AND linked.outlet_id=comp.outlet_id
         AND linked.operation_id=comp.operation_id
        LEFT JOIN bar_local.stock_movements movement ON movement.id=linked.stock_movement_id
         AND movement.business_id=linked.business_id AND movement.outlet_id=linked.outlet_id
         AND movement.product_id=linked.product_id AND movement.operation_id=linked.operation_id
       WHERE comp.business_id=c.business_id AND comp.outlet_id=v_outlet
         AND sale.status='completed' AND sale.business_date BETWEEN v_from AND v_to
         AND (movement.id IS NULL
           OR linked.movement_delta IS DISTINCT FROM movement.delta
           OR linked.movement_reason IS DISTINCT FROM movement.reason
           OR linked.unit_cost IS DISTINCT FROM movement.unit_cost
           OR movement.business_date IS DISTINCT FROM sale.business_date)
    ) OR EXISTS (
      SELECT 1
        FROM bar_local.sale_comps comp
        JOIN bar_local.sales sale ON sale.id=comp.sale_id
         AND sale.business_id=comp.business_id AND sale.outlet_id=comp.outlet_id
         AND sale.operation_id=comp.operation_id
        JOIN bar_local.stock_movements movement ON movement.operation_id=comp.operation_id
         AND movement.business_id=comp.business_id AND movement.outlet_id=comp.outlet_id
       WHERE comp.business_id=c.business_id AND comp.outlet_id=v_outlet
         AND sale.status='completed' AND sale.business_date BETWEEN v_from AND v_to
         AND NOT EXISTS (
           SELECT 1 FROM bar_local.sale_comp_stock_movements linked
            WHERE linked.comp_id=comp.id AND linked.stock_movement_id=movement.id
              AND linked.business_id=movement.business_id AND linked.outlet_id=movement.outlet_id
              AND linked.product_id=movement.product_id AND linked.operation_id=movement.operation_id
              AND linked.movement_delta IS NOT DISTINCT FROM movement.delta
              AND linked.movement_reason IS NOT DISTINCT FROM movement.reason
              AND linked.unit_cost IS NOT DISTINCT FROM movement.unit_cost)
    ) THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A complimentary sale stock movement is missing or differs from its immutable link. Refresh and reconcile the stock ledger before using recipe variance.');
    END IF;

  WITH completed_sales AS ($new$;
  IF strpos(v_definition,v_old)=0 THEN
    RAISE EXCEPTION 'Recipe variance query branch changed; comp evidence guard was not installed';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$  ), recorded_by_operation AS (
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
  ), recorded_by_product AS ($old$;
  v_new:=$new$  ), recorded_by_operation AS (
    SELECT movement.business_id,movement.outlet_id,movement.business_date,movement.operation_id,movement.product_id,
      -sum(movement.delta) AS actual_quantity,
      sum((-movement.delta)*movement.unit_cost) AS actual_cost,
      count(*)::integer AS movement_count,
      count(*) FILTER (WHERE movement.unit_cost IS NULL)::integer AS missing_movement_costs
    FROM (
      SELECT m.business_id,m.outlet_id,m.business_date,m.operation_id,m.product_id,m.delta,m.unit_cost
        FROM bar_local.stock_movements m
        JOIN completed_operations op ON op.business_id=m.business_id AND op.outlet_id=m.outlet_id
          AND op.business_date=m.business_date AND op.operation_id=m.operation_id
       WHERE m.business_id=c.business_id AND m.outlet_id=v_outlet
         AND m.business_date BETWEEN v_from AND v_to AND m.delta<0
         AND m.reason='sale.recipe.depletion'
         AND NOT EXISTS (
           SELECT 1 FROM bar_local.sale_comps comp
            WHERE comp.business_id=m.business_id AND comp.outlet_id=m.outlet_id
              AND comp.operation_id=m.operation_id)
      UNION ALL
      SELECT linked.business_id,linked.outlet_id,sale.business_date,linked.operation_id,
        linked.product_id,linked.movement_delta,linked.unit_cost
        FROM bar_local.sale_comp_stock_movements linked
        JOIN bar_local.sale_comps comp ON comp.id=linked.comp_id
         AND comp.business_id=linked.business_id AND comp.outlet_id=linked.outlet_id
         AND comp.operation_id=linked.operation_id
        JOIN bar_local.sales sale ON sale.id=comp.sale_id
         AND sale.business_id=comp.business_id AND sale.outlet_id=comp.outlet_id
         AND sale.operation_id=comp.operation_id
        JOIN completed_operations op ON op.business_id=linked.business_id
         AND op.outlet_id=linked.outlet_id AND op.business_date=sale.business_date
         AND op.operation_id=linked.operation_id
       WHERE linked.business_id=c.business_id AND linked.outlet_id=v_outlet
         AND sale.status='completed' AND sale.business_date BETWEEN v_from AND v_to
         AND linked.movement_delta<0 AND linked.movement_reason='sale.recipe.depletion'
    ) movement
    GROUP BY movement.business_id,movement.outlet_id,movement.business_date,
      movement.operation_id,movement.product_id
  ), recorded_by_product AS ($new$;
  IF strpos(v_definition,v_old)=0 THEN
    RAISE EXCEPTION 'Recipe variance movement projection changed; exact comp source was not installed';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  EXECUTE v_definition;
END;
$migration$;
