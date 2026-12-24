-- Candidate only. Apply after candidate.sql in an isolated database.
-- Restrict this first guard to one direct line per restock. A journal has no
-- per-line cost columns, so multi-line historical returns cannot be safely
-- apportioned. Refuse them until a durable per-allocation ledger is qualified.
ALTER FUNCTION bar_local.sale_source_cogs_amount(uuid,uuid)
  RENAME TO sale_source_cogs_amount_before_line_guard;
REVOKE ALL ON FUNCTION bar_local.sale_source_cogs_amount_before_line_guard(uuid,uuid)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.sale_source_cogs_amount(p_sale_id uuid,p_operation_id uuid)
RETURNS numeric LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,bar_local AS $$
DECLARE
  s bar_local.sales%ROWTYPE;
  original bar_local.sales%ROWTYPE;
  line_id uuid;
  v_product_id uuid;
  original_qty numeric;
  source_qty numeric;
  source_raw numeric;
  source_valid boolean;
  source_movements integer;
  rounded_lines numeric;
  original_posted numeric;
  prior_raw numeric;
  prior_qty numeric;
  prior_posted numeric;
  current_raw numeric;
  current_qty numeric;
  candidate numeric;
  target numeric;
  op_status text;
BEGIN
  SELECT * INTO s FROM bar_local.sales WHERE id=p_sale_id AND operation_id=p_operation_id;
  IF NOT FOUND OR s.original_sale_id IS NULL THEN
    RETURN bar_local.sale_source_cogs_amount_before_line_guard(p_sale_id,p_operation_id);
  END IF;
  SELECT status INTO op_status FROM bar_local.operations WHERE operation_id=p_operation_id
    AND business_id=s.business_id AND outlet_id=s.outlet_id;
  IF op_status IS DISTINCT FROM 'executing' OR NOT EXISTS (
    SELECT 1 FROM bar_local.stock_movements WHERE business_id=s.business_id AND outlet_id=s.outlet_id
      AND operation_id=p_operation_id AND reason='sale.return.restock'
  ) THEN
    RETURN bar_local.sale_source_cogs_amount_before_line_guard(p_sale_id,p_operation_id);
  END IF;
  SELECT * INTO original FROM bar_local.sales WHERE id=s.original_sale_id AND business_id=s.business_id
    AND outlet_id=s.outlet_id AND original_sale_id IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','The original sale cannot be verified.');
  END IF;
  IF EXISTS (SELECT 1 FROM bar_local.sale_lines l WHERE l.sale_id=original.id
      AND coalesce(l.recipe_snapshot,'[]'::jsonb)<>'[]'::jsonb)
    OR EXISTS (SELECT 1 FROM bar_local.sale_lines l WHERE l.sale_id=original.id
      GROUP BY l.product_id HAVING count(*)<>1) THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED',
      'Recipe and repeated-product restocks require per-allocation reconciliation.');
  END IF;

  -- The existing candidate checks full movement, lot, journal and mapping
  -- provenance under the same sale lock. It makes no changes.
  candidate:=bar_local.sale_source_cogs_amount_before_line_guard(p_sale_id,p_operation_id);
  IF candidate IS NULL OR candidate>0 THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','The return cost cannot be verified.');
  END IF;
  IF (SELECT count(*) FROM bar_local.sale_lines WHERE sale_id=s.id)<>1
    OR (SELECT count(*) FROM bar_local.sale_return_line_allocations WHERE return_sale_id=s.id)<>1 THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED',
      'Multi-line restocks require per-allocation cost reconciliation.');
  END IF;
  SELECT ol.id,ol.product_id,ol.quantity INTO line_id,v_product_id,original_qty
    FROM bar_local.sale_return_line_allocations a
    JOIN bar_local.sale_lines ol ON ol.id=a.original_sale_line_id AND ol.sale_id=original.id
    JOIN bar_local.sale_lines rl ON rl.id=a.return_sale_line_id AND rl.sale_id=s.id
    WHERE a.business_id=s.business_id AND a.original_sale_id=original.id AND a.return_sale_id=s.id
      AND rl.product_id=ol.product_id AND rl.quantity=-a.quantity;
  IF NOT FOUND OR original_qty<=0 OR
    (SELECT count(*) FROM bar_local.sale_lines ol WHERE ol.sale_id=original.id AND ol.product_id=v_product_id)<>1 THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','The original return line is ambiguous.');
  END IF;

  -- One source movement and exact lot allocation must establish this line's
  -- own ceiling. Reject unlinked costs, including a zero-cost guess.
  SELECT count(DISTINCT m.id),sum(-e.delta_quantity),sum(-e.delta_quantity*origin.unit_cost),
    bool_and(coalesce(m.delta<0 AND e.delta_quantity<0 AND e.business_id=s.business_id
      AND e.outlet_id=s.outlet_id AND e.product_id=v_product_id AND lot.business_id=s.business_id
      AND lot.outlet_id=s.outlet_id AND lot.product_id=v_product_id AND origin.business_id=s.business_id
      AND origin.outlet_id=s.outlet_id AND origin.product_id=v_product_id AND origin.unit_cost>=0,false))
    INTO source_movements,source_qty,source_raw,source_valid
    FROM bar_local.stock_movements m
    JOIN bar_local.stock_lot_events e ON e.stock_movement_id=m.id AND e.event_kind='allocate'
    LEFT JOIN bar_local.stock_lots lot ON lot.id=e.lot_id
    LEFT JOIN bar_local.stock_movements origin ON origin.id=lot.origin_movement_id
    WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id AND m.operation_id=original.operation_id
      AND m.product_id=v_product_id AND m.reason='sale.depletion';
  IF source_movements<>1 OR source_valid IS DISTINCT FROM true OR source_qty IS DISTINCT FROM original_qty
    OR EXISTS (SELECT 1 FROM bar_local.stock_movements m WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id
      AND m.operation_id=original.operation_id AND m.product_id=v_product_id AND m.reason='sale.depletion'
      AND -m.delta IS DISTINCT FROM source_qty) THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','The original line lot cost is incomplete.');
  END IF;
  -- A source journal rounded across products may differ from the sum of
  -- independently rounded line ceilings. Do not allocate that cent to a
  -- different product without a durable, approved source allocation.
  SELECT sum(round(x.raw,2)) INTO rounded_lines FROM (
    SELECT m.product_id,sum(-e.delta_quantity*origin.unit_cost) AS raw
    FROM bar_local.stock_movements m JOIN bar_local.stock_lot_events e ON e.stock_movement_id=m.id AND e.event_kind='allocate'
    JOIN bar_local.stock_lots lot ON lot.id=e.lot_id JOIN bar_local.stock_movements origin ON origin.id=lot.origin_movement_id
    WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id AND m.operation_id=original.operation_id
      AND m.reason IN ('sale.depletion','sale.recipe.depletion') GROUP BY m.product_id
  ) x;
  original_posted:=bar_local.sale_source_cogs_amount_before_cumulative_returns(original.id,original.operation_id);
  IF rounded_lines IS DISTINCT FROM original_posted THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Original product cost rounding requires reconciliation.');
  END IF;
  -- Historical restocks must each identify exactly one original line. A
  -- single journal cannot disambiguate multi-line historical corrections.
  IF EXISTS (
    SELECT 1 FROM bar_local.sales r WHERE r.original_sale_id=original.id AND r.id<>s.id
      AND r.business_id=s.business_id AND r.outlet_id=s.outlet_id
      AND EXISTS (SELECT 1 FROM bar_local.stock_movements m WHERE m.operation_id=r.operation_id
        AND m.business_id=s.business_id AND m.outlet_id=s.outlet_id AND m.reason='sale.return.restock')
      AND ((SELECT count(*) FROM bar_local.sale_lines WHERE sale_id=r.id)<>1
        OR (SELECT count(*) FROM bar_local.sale_return_line_allocations WHERE return_sale_id=r.id)<>1)
  ) THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Earlier multi-line restocks require reconciliation.');
  END IF;
  SELECT coalesce(sum(e.delta_quantity*origin.unit_cost),0),coalesce(sum(e.delta_quantity),0)
    INTO prior_raw,prior_qty
    FROM bar_local.sale_return_line_allocations a JOIN bar_local.sales r ON r.id=a.return_sale_id
    JOIN bar_local.operations op ON op.operation_id=r.operation_id AND op.business_id=s.business_id
      AND op.outlet_id=s.outlet_id AND op.status='committed'
    JOIN bar_local.stock_movements m ON m.operation_id=r.operation_id AND m.business_id=s.business_id
      AND m.outlet_id=s.outlet_id AND m.product_id=v_product_id AND m.reason='sale.return.restock'
    JOIN bar_local.stock_lot_events e ON e.stock_movement_id=m.id AND e.event_kind IN ('return_restore','return_quarantine')
    JOIN bar_local.stock_lots lot ON lot.id=e.linked_lot_id
    JOIN bar_local.stock_movements origin ON origin.id=lot.origin_movement_id
    WHERE a.original_sale_line_id=line_id AND a.original_sale_id=original.id AND r.id<>s.id;
  SELECT coalesce(sum(l.credit-l.debit),0) INTO prior_posted
    FROM bar_local.sale_return_line_allocations a JOIN bar_local.sales r ON r.id=a.return_sale_id
    JOIN bar_local.journal_entries j ON j.source_id=r.id AND j.operation_id=r.operation_id
      AND j.business_id=s.business_id AND j.source_type IN ('sale.return','sale.void')
    JOIN bar_local.journal_lines l ON l.entry_id=j.id AND l.description='Cost of goods sold'
    WHERE a.original_sale_line_id=line_id AND a.original_sale_id=original.id AND r.id<>s.id;
  SELECT coalesce(sum(e.delta_quantity*origin.unit_cost),0),coalesce(sum(e.delta_quantity),0)
    INTO current_raw,current_qty FROM bar_local.stock_movements m
    JOIN bar_local.stock_lot_events e ON e.stock_movement_id=m.id AND e.event_kind IN ('return_restore','return_quarantine')
    JOIN bar_local.stock_lots lot ON lot.id=e.linked_lot_id JOIN bar_local.stock_movements origin ON origin.id=lot.origin_movement_id
    WHERE m.operation_id=s.operation_id AND m.business_id=s.business_id AND m.outlet_id=s.outlet_id
      AND m.product_id=v_product_id AND m.reason='sale.return.restock';
  target:=CASE WHEN prior_qty+current_qty=original_qty THEN round(source_raw,2) ELSE round(prior_raw+current_raw,2) END;
  IF current_qty<=0 OR prior_qty+current_qty>original_qty OR prior_posted<>round(prior_raw,2)
     OR prior_posted<0 OR target<prior_posted OR target>round(source_raw,2)
     OR candidate IS DISTINCT FROM -(target-prior_posted) THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED',
      'This return would transfer cost between original lines or exceed its posted line cost. Reconcile the sale.');
  END IF;
  RETURN candidate;
END;
$$;
ALTER FUNCTION bar_local.sale_source_cogs_amount(uuid,uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.sale_source_cogs_amount(uuid,uuid) FROM PUBLIC,bar_local_runtime;
