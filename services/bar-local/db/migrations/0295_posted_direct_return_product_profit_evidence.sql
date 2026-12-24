-- Read-only attribution for directly tracked
-- ordinary returns and voids with exact original-line and lot evidence.
-- Post-close, recipe, waste, unlinked, historical and ambiguous rows stay
-- unattributed. No financial, operation or stock record is changed.
CREATE FUNCTION bar_local.posted_direct_return_product_profit_evidence(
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
           -round(sum(mv.cost),2) AS cost,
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
           AND m.reference=original.id::text||':line:'||o.id::text
      ) mv ON true
     WHERE r.sale_id=s.id GROUP BY r.product_id
  )
  SELECT jsonb_agg(jsonb_build_object('product_id',product_id,'name',name,'revenue',revenue::text,'cost',cost::text)
                   ORDER BY product_id),bool_and(valid),sum(cost),sum(revenue)
    INTO result,valid_products,product_cost,product_revenue FROM proven;
  IF valid_products IS DISTINCT FROM true OR product_cost IS DISTINCT FROM posted_cost
     OR product_revenue IS DISTINCT FROM posted_revenue THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('basis','posted_direct_return_lot_cost_v1','rows',result);
END;
$$;
ALTER FUNCTION bar_local.posted_direct_return_product_profit_evidence(uuid,uuid,uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.posted_direct_return_product_profit_evidence(uuid,uuid,uuid) FROM PUBLIC,bar_local_runtime;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_return_profit;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_return_profit(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; reply jsonb; item jsonb; evidence jsonb; items jsonb:='[]'::jsonb;
BEGIN
  reply:=bar_local.query_dispatch_before_return_profit(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  IF p_query<>'accounting.journal_entries' OR coalesce(p_filters->>'product_profit_evidence','')<>'true'
    THEN RETURN reply; END IF;
  c:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  IF NOT ('pos.reports'=ANY(coalesce(c.capabilities,ARRAY[]::text[]))) THEN RETURN reply; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(reply->'data') LOOP
    IF item->>'source_type' IN ('sale.return','sale.void') THEN
      evidence:=bar_local.posted_direct_return_product_profit_evidence(c.business_id,c.outlet_id,(item->>'id')::uuid);
      IF evidence IS NOT NULL THEN item:=item||jsonb_build_object('product_profit_evidence',evidence); END IF;
    END IF;
    items:=items||jsonb_build_array(item);
  END LOOP;
  RETURN jsonb_set(reply,'{data}',items);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
