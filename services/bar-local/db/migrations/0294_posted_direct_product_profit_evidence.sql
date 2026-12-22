-- Read-only evidence for directly tracked original sales. Recipe, return,
-- untracked, historical and rounding-ambiguous sales remain unattributed.
-- No journal, sale or inventory record is rewritten.
CREATE FUNCTION bar_local.posted_direct_product_profit_evidence(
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
           round(sum(cost),2) AS cost FROM priced GROUP BY product_id
  ), combined AS (
    SELECT coalesce(sold.product_id,costs.product_id) AS product_id,sold.name,sold.revenue,costs.cost,
           sold.valid AND costs.valid AND sold.quantity=costs.quantity AS valid
      FROM sold FULL JOIN costs USING (product_id)
  )
  SELECT jsonb_agg(jsonb_build_object('product_id',product_id,'name',name,'revenue',revenue::text,'cost',cost::text)
                   ORDER BY product_id),
         bool_and(coalesce(valid,false)),sum(cost),sum(revenue)
    INTO result,valid_products,product_cost,product_revenue FROM combined;
  IF valid_products IS DISTINCT FROM true OR product_cost IS DISTINCT FROM posted_cost
     OR product_revenue IS DISTINCT FROM posted_revenue THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('basis','posted_direct_sale_lot_cost_v1','rows',result);
END;
$$;
ALTER FUNCTION bar_local.posted_direct_product_profit_evidence(uuid,uuid,uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.posted_direct_product_profit_evidence(uuid,uuid,uuid) FROM PUBLIC,bar_local_runtime;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_product_profit;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_product_profit(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; reply jsonb; item jsonb; evidence jsonb; items jsonb:='[]'::jsonb;
BEGIN
  reply:=bar_local.query_dispatch_before_product_profit(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  IF p_query<>'accounting.journal_entries' OR coalesce(p_filters->>'product_profit_evidence','')<>'true'
     THEN RETURN reply; END IF;
  c:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  -- The underlying query already enforces accounting.read and the feature.
  IF NOT ('pos.reports'=ANY(coalesce(c.capabilities,ARRAY[]::text[]))) THEN RETURN reply; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(reply->'data') LOOP
    IF item->>'source_type'='sale' THEN
      evidence:=bar_local.posted_direct_product_profit_evidence(c.business_id,c.outlet_id,(item->>'id')::uuid);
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
