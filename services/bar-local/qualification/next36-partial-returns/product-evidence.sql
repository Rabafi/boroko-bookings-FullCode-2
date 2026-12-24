-- Candidate only. Replace 0294/0295 evidence helpers, retaining their scoped query dispatch.
CREATE OR REPLACE FUNCTION bar_local.posted_direct_product_profit_evidence(
  p_business uuid, p_outlet uuid, p_journal uuid
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,bar_local AS $$
DECLARE
  s bar_local.sales%ROWTYPE;
  posted_cost numeric;
  posted_inventory numeric;
  posted_revenue numeric;
  cost_count integer;
  inventory_count integer;
  valid_lines boolean;
  result jsonb;
  valid_products boolean;
  product_cost numeric;
  product_revenue numeric;
BEGIN
  SELECT sale.* INTO s
    FROM bar_local.journal_entries j JOIN bar_local.sales sale ON sale.id=j.source_id
   WHERE j.id=p_journal AND j.business_id=p_business AND j.source_type='sale'
     AND sale.business_id=p_business AND sale.outlet_id=p_outlet
     AND sale.original_sale_id IS NULL AND sale.operation_id=j.operation_id
     AND sale.business_date=j.entry_date;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT sum(l.debit-l.credit) FILTER (WHERE l.description='Cost of goods sold' AND a.type='expense'),
         sum(l.credit-l.debit) FILTER (WHERE l.description='Inventory relieved' AND a.type='asset'),
         sum(l.credit-l.debit) FILTER (WHERE l.description='Sales revenue' OR l.description LIKE 'Sales revenue: %'),
         count(*) FILTER (WHERE l.description='Cost of goods sold'),
         count(*) FILTER (WHERE l.description='Inventory relieved'),
         bool_and(CASE
           WHEN l.description='Cost of goods sold' THEN a.type='expense'
           WHEN l.description='Inventory relieved' THEN a.type='asset'
           WHEN l.description='Sales revenue' OR l.description LIKE 'Sales revenue: %' THEN a.type='revenue'
           ELSE true END)
    INTO posted_cost,posted_inventory,posted_revenue,cost_count,inventory_count,valid_lines
    FROM bar_local.journal_lines l JOIN bar_local.accounting_accounts a ON a.code=l.account_code
   WHERE l.entry_id=p_journal;
  IF valid_lines IS DISTINCT FROM true OR cost_count<>1 OR inventory_count<>1
     OR posted_cost IS NULL OR posted_cost<=0 OR posted_cost IS DISTINCT FROM posted_inventory
     OR posted_revenue IS NULL OR posted_revenue<>s.subtotal
     OR bar_local.sale_source_cogs_amount(s.id,s.operation_id) IS DISTINCT FROM posted_cost THEN
    RETURN NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM bar_local.sale_lines WHERE sale_id=s.id
      AND coalesce(recipe_snapshot,'[]'::jsonb)<>'[]'::jsonb) THEN RETURN NULL; END IF;

  WITH sold AS (
    SELECT product_id, min(name_snapshot) AS name, sum(quantity) AS quantity,
           sum(line_subtotal-coalesce(line_discount,0)) AS revenue,
           bool_and(quantity>0 AND line_subtotal>=coalesce(line_discount,0)) AS valid
      FROM bar_local.sale_lines WHERE sale_id=s.id GROUP BY product_id
  ), movements AS (
    SELECT m.id,m.product_id,m.delta,m.reason,m.unit_cost
      FROM bar_local.stock_movements m
     WHERE m.business_id=p_business AND m.outlet_id=p_outlet AND m.operation_id=s.operation_id
       AND m.reason IN ('sale.depletion','sale.recipe.depletion')
  ), priced AS (
    SELECT m.product_id,abs(m.delta) AS quantity,
      CASE WHEN m.reason<>'sale.depletion' OR m.delta>=0 THEN NULL
           WHEN alloc.n=0 THEN CASE WHEN m.unit_cost>=0 THEN abs(m.delta)*m.unit_cost END
           WHEN alloc.qty=abs(m.delta) AND alloc.valid THEN alloc.cost
           ELSE NULL END AS cost
      FROM movements m
      LEFT JOIN LATERAL (
        SELECT count(*) AS n,sum(-e.delta_quantity) AS qty,
               bool_and(e.delta_quantity<0 AND e.business_id=p_business AND e.outlet_id=p_outlet
                 AND e.product_id=m.product_id AND lot.business_id=p_business AND lot.outlet_id=p_outlet
                 AND lot.product_id=m.product_id AND origin.business_id=p_business
                 AND origin.outlet_id=p_outlet AND origin.product_id=m.product_id
                 AND origin.unit_cost IS NOT NULL AND origin.unit_cost>=0) AS valid,
               sum(-e.delta_quantity*origin.unit_cost) AS cost
          FROM bar_local.stock_lot_events e
          LEFT JOIN bar_local.stock_lots lot ON lot.id=e.lot_id
          LEFT JOIN bar_local.stock_movements origin ON origin.id=lot.origin_movement_id
         WHERE e.stock_movement_id=m.id AND e.event_kind='allocate'
      ) alloc ON true
  ), costs AS (
    SELECT product_id,sum(quantity) AS quantity,bool_and(cost IS NOT NULL) AS valid,
           sum(cost) AS cost FROM priced GROUP BY product_id
  ), combined AS (
    SELECT coalesce(sold.product_id,costs.product_id) AS product_id,sold.name,sold.revenue,costs.cost,
           sold.valid AND costs.valid AND sold.quantity=costs.quantity AS valid
      FROM sold FULL JOIN costs USING (product_id)
  )
  SELECT jsonb_agg(jsonb_build_object('product_id',product_id,'name',name,'revenue',revenue::text,'raw_cost',cost::text)
                   ORDER BY product_id),
         bool_and(coalesce(valid,false)),sum(cost),sum(revenue)
    INTO result,valid_products,product_cost,product_revenue FROM combined;
  IF valid_products IS DISTINCT FROM true OR round(product_cost,2) IS DISTINCT FROM posted_cost
     OR product_revenue IS DISTINCT FROM posted_revenue THEN RETURN NULL; END IF;
  result:=bar_local.allocate_verified_product_cost(result,posted_cost);
  IF result IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('basis','posted_direct_sale_lot_cost_v1','rows',result);
END;
$$;
CREATE FUNCTION bar_local.verified_return_product_evidence_before_caps(
  p_business uuid, p_outlet uuid, p_journal uuid
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,bar_local AS $$
DECLARE
  s bar_local.sales%ROWTYPE;
  original bar_local.sales%ROWTYPE;
  original_journal uuid;
  original_postings integer;
  posted_cost numeric;
  posted_inventory numeric;
  posted_revenue numeric;
  cost_count integer;
  inventory_count integer;
  valid_lines boolean;
  valid_products boolean;
  product_cost numeric;
  product_revenue numeric;
  result jsonb;
  line_count integer;
  movement_count integer;
BEGIN
  SELECT sale.* INTO s
    FROM bar_local.journal_entries j JOIN bar_local.sales sale ON sale.id=j.source_id
   WHERE j.id=p_journal AND j.business_id=p_business AND j.source_type IN ('sale.return','sale.void')
     AND sale.business_id=p_business AND sale.outlet_id=p_outlet AND sale.original_sale_id IS NOT NULL
     AND sale.operation_id=j.operation_id AND sale.business_date=j.entry_date;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO original FROM bar_local.sales
   WHERE id=s.original_sale_id AND business_id=p_business AND outlet_id=p_outlet AND original_sale_id IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT j.id,count(*) OVER () INTO original_journal,original_postings
    FROM bar_local.journal_entries j
   WHERE j.business_id=p_business AND j.source_type='sale' AND j.source_id=original.id
     AND j.operation_id=original.operation_id AND j.entry_date=original.business_date;
  IF NOT FOUND OR original_postings<>1 THEN RETURN NULL; END IF;
  IF bar_local.posted_direct_product_profit_evidence(p_business,p_outlet,original_journal) IS NULL THEN RETURN NULL; END IF;

  SELECT sum(l.debit-l.credit) FILTER (WHERE l.description='Cost of goods sold' AND a.type='expense'),
         sum(l.credit-l.debit) FILTER (WHERE l.description='Inventory relieved' AND a.type='asset'),
         sum(l.credit-l.debit) FILTER (WHERE l.description='Sales revenue' OR l.description LIKE 'Sales revenue: %'),
         count(*) FILTER (WHERE l.description='Cost of goods sold'),
         count(*) FILTER (WHERE l.description='Inventory relieved'),
         bool_and(CASE WHEN l.description='Cost of goods sold' THEN a.type='expense'
           WHEN l.description='Inventory relieved' THEN a.type='asset'
           WHEN l.description='Sales revenue' OR l.description LIKE 'Sales revenue: %' THEN a.type='revenue'
           ELSE true END)
    INTO posted_cost,posted_inventory,posted_revenue,cost_count,inventory_count,valid_lines
    FROM bar_local.journal_lines l JOIN bar_local.accounting_accounts a ON a.code=l.account_code
   WHERE l.entry_id=p_journal;
  IF valid_lines IS DISTINCT FROM true OR cost_count<>1 OR inventory_count<>1
     OR posted_cost IS NULL OR posted_cost>=0 OR posted_cost IS DISTINCT FROM posted_inventory
     OR posted_revenue IS NULL OR posted_revenue>0 OR posted_revenue<>s.subtotal
     OR bar_local.sale_source_cogs_amount(s.id,s.operation_id) IS DISTINCT FROM posted_cost
    THEN RETURN NULL; END IF;

  SELECT count(*) INTO line_count FROM bar_local.sale_lines WHERE sale_id=s.id;
  SELECT count(*) INTO movement_count FROM bar_local.stock_movements
   WHERE business_id=p_business AND outlet_id=p_outlet AND operation_id=s.operation_id AND reason='sale.return.restock';
  IF line_count=0 OR movement_count<>line_count THEN RETURN NULL; END IF;

  WITH proven AS (
    SELECT r.product_id,min(r.name_snapshot) AS name,
           sum(r.line_subtotal-coalesce(r.line_discount,0)) AS revenue,
           sum(mv.cost) AS raw_cost,
           bool_and(coalesce(
             a.id IS NOT NULL AND o.id IS NOT NULL AND o.sale_id=original.id
             AND a.business_id=p_business AND a.original_sale_id=original.id AND a.return_sale_id=s.id
             AND o.operation_id=original.operation_id
             AND r.operation_id=s.operation_id AND r.product_id=o.product_id
             AND r.quantity=-a.quantity AND r.line_subtotal=-a.gross_amount
             AND coalesce(r.line_discount,0)=-a.discount_amount AND r.line_tax=-a.tax_amount
             AND coalesce(o.recipe_snapshot,'[]'::jsonb)='[]'::jsonb
             AND (SELECT count(*) FROM bar_local.sale_lines ol WHERE ol.sale_id=original.id AND ol.product_id=r.product_id)=1
             AND mv.n=1 AND mv.qty=a.quantity AND mv.valid AND mv.event_qty=a.quantity, false)) AS valid
      FROM bar_local.sale_lines r
      LEFT JOIN bar_local.sale_return_line_allocations a ON a.return_sale_line_id=r.id
      LEFT JOIN bar_local.sale_lines o ON o.id=a.original_sale_line_id
      LEFT JOIN LATERAL (
        SELECT count(*) AS n,sum(m.delta) AS qty,bool_and(ev.valid) AS valid,
               sum(ev.qty) AS event_qty,sum(ev.cost) AS cost
          FROM bar_local.stock_movements m
          LEFT JOIN LATERAL (
            SELECT sum(e.delta_quantity) AS qty,
                   sum(e.delta_quantity*origin.unit_cost) AS cost,
                   bool_and(coalesce(
                     e.event_kind IN ('return_restore','return_quarantine') AND e.delta_quantity>0
                     AND e.business_id=p_business AND e.outlet_id=p_outlet AND e.product_id=r.product_id
                     AND restored.business_id=p_business AND restored.outlet_id=p_outlet
                     AND restored.product_id=r.product_id AND restored.origin_movement_id=m.id
                     AND restored.parent_lot_id=e.linked_lot_id
                     AND lot.business_id=p_business AND lot.outlet_id=p_outlet AND lot.product_id=r.product_id
                     AND origin.business_id=p_business AND origin.outlet_id=p_outlet
                     AND origin.product_id=r.product_id AND origin.unit_cost IS NOT NULL AND origin.unit_cost>=0
                     AND src.id IS NOT NULL AND alloc.qty IS NOT NULL AND alloc.qty>0
                     AND (SELECT coalesce(sum(back.delta_quantity),0) FROM bar_local.stock_lot_events back
                           WHERE back.linked_lot_id=e.linked_lot_id AND back.reference=src.id::text
                             AND back.event_kind IN ('return_restore','return_quarantine'))<=alloc.qty, false)) AS valid
              FROM bar_local.stock_lot_events e
              LEFT JOIN bar_local.stock_lots restored ON restored.id=e.lot_id
              LEFT JOIN bar_local.stock_lots lot ON lot.id=e.linked_lot_id
              LEFT JOIN bar_local.stock_movements origin ON origin.id=lot.origin_movement_id
              LEFT JOIN bar_local.stock_movements src ON src.id::text=e.reference
                AND src.business_id=p_business AND src.outlet_id=p_outlet AND src.product_id=r.product_id
                AND src.operation_id=original.operation_id AND src.reason='sale.depletion'
              LEFT JOIN LATERAL (
                SELECT sum(-se.delta_quantity) AS qty
                  FROM bar_local.stock_lot_events se
                 WHERE se.stock_movement_id=src.id AND se.lot_id=e.linked_lot_id AND se.event_kind='allocate'
                   AND se.delta_quantity<0 AND se.business_id=p_business AND se.outlet_id=p_outlet
                   AND se.product_id=r.product_id
              ) alloc ON true
             WHERE e.stock_movement_id=m.id
          ) ev ON true
         WHERE m.business_id=p_business AND m.outlet_id=p_outlet AND m.operation_id=s.operation_id
           AND m.reason='sale.return.restock' AND m.product_id=r.product_id
           AND ((a.post_close_operation_id IS NULL AND m.reference=original.id::text||':line:'||o.id::text)
             OR (a.post_close_operation_id=s.operation_id AND m.reference='post-close:'||original.id::text||':line:'||o.id::text))
      ) mv ON true
     WHERE r.sale_id=s.id GROUP BY r.product_id
  )
  SELECT jsonb_agg(jsonb_build_object('product_id',product_id,'name',name,'revenue',revenue::text,'raw_cost',raw_cost::text)
                   ORDER BY product_id),bool_and(valid),sum(revenue)
    INTO result,valid_products,product_revenue FROM proven;
  IF valid_products IS DISTINCT FROM true OR product_revenue IS DISTINCT FROM posted_revenue THEN RETURN NULL; END IF;
  result:=bar_local.allocate_verified_product_cost(result,posted_cost);
  IF result IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('basis','posted_direct_return_lot_cost_v1','rows',result);
END;
$$;
ALTER FUNCTION bar_local.verified_return_product_evidence_before_caps(uuid,uuid,uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.verified_return_product_evidence_before_caps(uuid,uuid,uuid) FROM PUBLIC,bar_local_runtime;

-- A journal can balance while its rounded cents are assigned to a product
-- that never owned those cents in the original posting. Check all linked
-- corrections against the original product allocation before publishing any
-- return breakdown. Missing evidence or excessive history remains unallocated.
CREATE OR REPLACE FUNCTION bar_local.posted_direct_return_product_profit_evidence(
  p_business uuid,p_outlet uuid,p_journal uuid
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,bar_local AS $$
DECLARE
  current_sale bar_local.sales%ROWTYPE;
  original_journal uuid;
  original_count integer;
  correction_count integer;
  original_evidence jsonb;
  current_evidence jsonb;
  evidence jsonb;
  rows_seen jsonb:='[]'::jsonb;
  correction record;
BEGIN
  SELECT s.* INTO current_sale FROM bar_local.journal_entries j
    JOIN bar_local.sales s ON s.id=j.source_id AND s.business_id=j.business_id
     AND s.operation_id=j.operation_id AND s.business_date=j.entry_date
   WHERE j.id=p_journal AND j.business_id=p_business AND s.outlet_id=p_outlet
     AND j.source_type IN ('sale.return','sale.void') AND s.original_sale_id IS NOT NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT j.id,count(*) OVER () INTO original_journal,original_count
    FROM bar_local.sales s JOIN bar_local.journal_entries j ON j.source_id=s.id
     AND j.business_id=s.business_id AND j.operation_id=s.operation_id AND j.entry_date=s.business_date
   WHERE s.id=current_sale.original_sale_id AND s.business_id=p_business AND s.outlet_id=p_outlet
     AND s.original_sale_id IS NULL AND j.source_type='sale';
  IF NOT FOUND OR original_count<>1 THEN RETURN NULL; END IF;
  original_evidence:=bar_local.posted_direct_product_profit_evidence(p_business,p_outlet,original_journal);
  current_evidence:=bar_local.verified_return_product_evidence_before_caps(p_business,p_outlet,p_journal);
  IF original_evidence IS NULL OR current_evidence IS NULL THEN RETURN NULL; END IF;
  SELECT count(*) INTO correction_count FROM bar_local.sales s
   WHERE s.original_sale_id=current_sale.original_sale_id AND s.business_id=p_business AND s.outlet_id=p_outlet;
  IF correction_count>200 THEN RETURN NULL; END IF;
  FOR correction IN
    SELECT s.id,s.operation_id,s.business_date FROM bar_local.sales s
     WHERE s.original_sale_id=current_sale.original_sale_id AND s.business_id=p_business AND s.outlet_id=p_outlet
  LOOP
    IF correction.id=current_sale.id THEN
      evidence:=current_evidence;
    ELSE
      SELECT j.id,count(*) OVER () INTO original_journal,original_count FROM bar_local.journal_entries j
       WHERE j.source_id=correction.id AND j.business_id=p_business AND j.operation_id=correction.operation_id
         AND j.entry_date=correction.business_date AND j.source_type IN ('sale.return','sale.void');
      IF NOT FOUND OR original_count<>1 THEN RETURN NULL; END IF;
      IF NOT EXISTS (SELECT 1 FROM bar_local.stock_movements m WHERE m.business_id=p_business AND m.outlet_id=p_outlet
          AND m.operation_id=correction.operation_id AND m.reason='sale.return.restock') THEN
        -- Waste does not reverse COGS. A cost posting without restock is ambiguous.
        IF EXISTS (SELECT 1 FROM bar_local.journal_lines l WHERE l.entry_id=original_journal
          AND l.description IN ('Cost of goods sold','Inventory relieved')) THEN RETURN NULL; END IF;
        CONTINUE;
      END IF;
      evidence:=bar_local.verified_return_product_evidence_before_caps(p_business,p_outlet,original_journal);
      IF evidence IS NULL THEN RETURN NULL; END IF;
    END IF;
    rows_seen:=rows_seen||(evidence->'rows');
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM (
      SELECT product_id,sum(cost) AS cost,bool_and(cost<=0) AS valid
        FROM jsonb_to_recordset(rows_seen) AS r(product_id uuid,cost numeric) GROUP BY product_id
    ) used LEFT JOIN jsonb_to_recordset(original_evidence->'rows') AS original(product_id uuid,cost numeric)
      ON original.product_id=used.product_id
    WHERE original.product_id IS NULL OR used.valid IS DISTINCT FROM true OR original.cost IS NULL
      OR original.cost<0 OR -used.cost>original.cost
  ) THEN RETURN NULL; END IF;
  RETURN current_evidence;
END;
$$;
ALTER FUNCTION bar_local.posted_direct_return_product_profit_evidence(uuid,uuid,uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.posted_direct_return_product_profit_evidence(uuid,uuid,uuid) FROM PUBLIC,bar_local_runtime;
