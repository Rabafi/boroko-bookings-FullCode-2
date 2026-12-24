-- UNINSTALLED. Apply after 0296 in a disposable database only. Direct tracked
-- products with one original line and one depletion movement per product.
-- Historical journals are never changed. Earlier restocks without this
-- ledger, recipes and ambiguous provenance require manual reconciliation.
CREATE TABLE bar_local.next36_source_allocations (
  source_event_id uuid PRIMARY KEY REFERENCES bar_local.stock_lot_events(id),
  original_sale_id uuid NOT NULL REFERENCES bar_local.sales(id),
  original_line_id uuid NOT NULL REFERENCES bar_local.sale_lines(id),
  journal_id uuid NOT NULL REFERENCES bar_local.journal_entries(id),
  movement_id uuid NOT NULL REFERENCES bar_local.stock_movements(id),
  lot_id uuid NOT NULL REFERENCES bar_local.stock_lots(id),
  quantity numeric NOT NULL CHECK (quantity>0),
  unit_cost numeric NOT NULL CHECK (unit_cost>=0),
  cents bigint NOT NULL CHECK (cents>=0)
);
CREATE TABLE bar_local.next36_return_allocations (
  return_event_id uuid PRIMARY KEY REFERENCES bar_local.stock_lot_events(id),
  source_event_id uuid NOT NULL REFERENCES bar_local.next36_source_allocations(source_event_id),
  return_sale_id uuid NOT NULL REFERENCES bar_local.sales(id),
  return_line_id uuid NOT NULL REFERENCES bar_local.sale_lines(id),
  operation_id uuid NOT NULL REFERENCES bar_local.operations(operation_id),
  quantity numeric NOT NULL CHECK (quantity>0),
  cents bigint NOT NULL CHECK (cents>=0),
  UNIQUE(return_sale_id,source_event_id)
);
CREATE INDEX next36_source_sale_idx ON bar_local.next36_source_allocations(original_sale_id);
CREATE INDEX next36_return_source_idx ON bar_local.next36_return_allocations(source_event_id);
CREATE FUNCTION bar_local.next36_ledger_immutable() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$ BEGIN RAISE EXCEPTION 'Return cost evidence is immutable'; END $$;
CREATE TRIGGER next36_source_immutable BEFORE UPDATE OR DELETE ON bar_local.next36_source_allocations
  FOR EACH ROW EXECUTE FUNCTION bar_local.next36_ledger_immutable();
CREATE TRIGGER next36_return_immutable BEFORE UPDATE OR DELETE ON bar_local.next36_return_allocations
  FOR EACH ROW EXECUTE FUNCTION bar_local.next36_ledger_immutable();

ALTER FUNCTION bar_local.sale_source_cogs_amount(uuid,uuid) RENAME TO next36_legacy_source_cogs_amount;
REVOKE ALL ON FUNCTION bar_local.next36_legacy_source_cogs_amount(uuid,uuid) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.sale_source_cogs_amount(p_sale_id uuid,p_operation_id uuid)
RETURNS numeric LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  s bar_local.sales%ROWTYPE; orig bar_local.sales%ROWTYPE; op_status text;
  j uuid; posted numeric; inv numeric; nc integer; ni integer; typed boolean;
  raw_total numeric; allocated_total numeric; n integer; distinct_n integer;
  rec record; prior_qty numeric; prior_cents bigint; target bigint; total bigint:=0;
  restored numeric; expected_qty numeric; current_events integer; mapped_events integer:=0;
BEGIN
  SELECT * INTO s FROM bar_local.sales WHERE id=p_sale_id AND operation_id=p_operation_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF s.original_sale_id IS NULL THEN RETURN bar_local.next36_legacy_source_cogs_amount(p_sale_id,p_operation_id); END IF;
  SELECT status INTO op_status FROM bar_local.operations WHERE operation_id=p_operation_id
    AND business_id=s.business_id AND outlet_id=s.outlet_id;
  IF op_status='committed' THEN
    -- Read the immutable historical posting. Never recalculate it from newer returns.
    SELECT sum(l.debit-l.credit) FILTER(WHERE l.description='Cost of goods sold' AND a.type='expense'),
      sum(l.credit-l.debit) FILTER(WHERE l.description='Inventory relieved' AND a.type='asset'),
      count(*) FILTER(WHERE l.description='Cost of goods sold'),count(*) FILTER(WHERE l.description='Inventory relieved')
      INTO posted,inv,nc,ni FROM bar_local.journal_entries je JOIN bar_local.journal_lines l ON l.entry_id=je.id
      JOIN bar_local.accounting_accounts a ON a.code=l.account_code
      WHERE je.business_id=s.business_id AND je.source_id=s.id AND je.operation_id=s.operation_id
        AND je.source_type IN ('sale.return','sale.void');
    IF nc=1 AND ni=1 AND posted=inv AND posted<=0 THEN RETURN posted; END IF;
    RETURN NULL;
  END IF;
  IF op_status IS DISTINCT FROM 'executing' THEN RETURN NULL; END IF;
  IF NOT EXISTS(SELECT 1 FROM bar_local.stock_movements WHERE business_id=s.business_id AND outlet_id=s.outlet_id
    AND operation_id=s.operation_id AND reason='sale.return.restock') THEN RETURN NULL; END IF;
  SELECT * INTO orig FROM bar_local.sales WHERE id=s.original_sale_id AND business_id=s.business_id
    AND outlet_id=s.outlet_id AND original_sale_id IS NULL FOR UPDATE;
  IF NOT FOUND THEN PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Original sale is unavailable.'); END IF;
  IF EXISTS(SELECT 1 FROM bar_local.sale_lines WHERE sale_id=orig.id AND coalesce(recipe_snapshot,'[]')<>'[]')
    OR EXISTS(SELECT 1 FROM bar_local.sale_lines WHERE sale_id=orig.id GROUP BY product_id HAVING count(*)<>1) THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Recipe or repeated product costs require reconciliation.'); END IF;
  -- The return command has already allocated the line values and updated the
  -- original quantities under the same lock. Verify those allocations before
  -- attaching any cost evidence. This also covers prior waste dispositions.
  IF EXISTS (
    SELECT 1 FROM bar_local.sale_lines ol
    LEFT JOIN LATERAL (
      SELECT coalesce(sum(a.quantity),0) AS qty,coalesce(sum(a.gross_amount),0) AS gross,
        coalesce(sum(a.discount_amount),0) AS discount,coalesce(sum(a.tax_amount),0) AS tax
      FROM bar_local.sale_return_line_allocations a WHERE a.original_sale_line_id=ol.id
    ) allocated ON true
    WHERE ol.sale_id=orig.id AND (ol.quantity<=0 OR ol.returned_quantity IS DISTINCT FROM allocated.qty
      OR allocated.qty>ol.quantity OR allocated.gross>ol.line_subtotal
      OR allocated.discount>coalesce(ol.line_discount,0) OR allocated.tax>coalesce(ol.line_tax,0)
      OR allocated.gross-allocated.discount>ol.line_subtotal-coalesce(ol.line_discount,0))
  ) OR EXISTS (
    SELECT 1 FROM bar_local.sale_return_line_allocations a
    JOIN bar_local.sale_lines ol ON ol.id=a.original_sale_line_id
    JOIN bar_local.sale_lines rl ON rl.id=a.return_sale_line_id
    JOIN bar_local.sales rs ON rs.id=a.return_sale_id
    WHERE ol.sale_id=orig.id AND (a.business_id IS DISTINCT FROM s.business_id
      OR a.original_sale_id IS DISTINCT FROM orig.id OR rs.original_sale_id IS DISTINCT FROM orig.id
      OR rs.business_id IS DISTINCT FROM s.business_id OR rs.outlet_id IS DISTINCT FROM s.outlet_id
      OR rl.sale_id IS DISTINCT FROM rs.id OR rl.product_id IS DISTINCT FROM ol.product_id
      OR rl.quantity IS DISTINCT FROM -a.quantity OR rl.line_subtotal IS DISTINCT FROM -a.gross_amount
      OR rl.line_discount IS DISTINCT FROM -a.discount_amount OR rl.line_tax IS DISTINCT FROM -a.tax_amount)
  ) THEN PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Return line quantities or values require reconciliation.'); END IF;
  SELECT je.id INTO j FROM bar_local.source_gl_postings g JOIN bar_local.journal_entries je ON je.id=g.journal_entry_id
    WHERE g.business_id=s.business_id AND g.outlet_id=s.outlet_id AND g.source_type='sale' AND g.source_id=orig.id
      AND g.operation_id=orig.operation_id AND je.business_id=s.business_id AND je.source_type='sale'
      AND je.source_id=orig.id AND je.operation_id=orig.operation_id AND je.entry_date=orig.business_date;
  IF NOT FOUND THEN PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Original posting is unavailable.'); END IF;
  SELECT sum(l.debit-l.credit) FILTER(WHERE l.description='Cost of goods sold' AND a.type='expense'),
    sum(l.credit-l.debit) FILTER(WHERE l.description='Inventory relieved' AND a.type='asset'),
    count(*) FILTER(WHERE l.description='Cost of goods sold'),count(*) FILTER(WHERE l.description='Inventory relieved')
    INTO posted,inv,nc,ni FROM bar_local.journal_lines l JOIN bar_local.accounting_accounts a ON a.code=l.account_code
    WHERE l.entry_id=j;
  IF nc=0 AND ni=0 THEN posted:=0; ELSIF nc<>1 OR ni<>1 OR posted IS NULL OR posted<0 OR posted IS DISTINCT FROM inv THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Original cost posting is inconsistent.'); END IF;
  -- No untracked historical restock may be silently assigned to new evidence.
  IF EXISTS(SELECT 1 FROM bar_local.sales r WHERE r.original_sale_id=orig.id AND r.id<>s.id
    AND r.business_id=s.business_id AND r.outlet_id=s.outlet_id AND EXISTS(
      SELECT 1 FROM bar_local.stock_movements m WHERE m.operation_id=r.operation_id AND m.business_id=s.business_id
        AND m.outlet_id=s.outlet_id AND m.reason='sale.return.restock') AND NOT EXISTS(
      SELECT 1 FROM bar_local.next36_return_allocations a WHERE a.return_sale_id=r.id AND a.operation_id=r.operation_id)) THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Earlier restocks need cost allocation reconciliation.'); END IF;
  -- Each earlier restock must still match its own original committed journal.
  IF EXISTS (
    SELECT 1 FROM bar_local.sales r
    LEFT JOIN bar_local.operations op ON op.operation_id=r.operation_id AND op.business_id=s.business_id AND op.outlet_id=s.outlet_id
    LEFT JOIN LATERAL (SELECT count(*) AS n,coalesce(sum(a.cents),0) AS cents
      FROM bar_local.next36_return_allocations a WHERE a.return_sale_id=r.id AND a.operation_id=r.operation_id) allocated ON true
    LEFT JOIN LATERAL (SELECT count(DISTINCT je.id) AS journals,
      count(*) FILTER(WHERE l.description='Cost of goods sold') AS nc,
      count(*) FILTER(WHERE l.description='Inventory relieved') AS ni,
      sum(l.credit-l.debit) FILTER(WHERE l.description='Cost of goods sold' AND ac.type='expense') AS cost,
      sum(l.debit-l.credit) FILTER(WHERE l.description='Inventory relieved' AND ac.type='asset') AS inventory
      FROM bar_local.source_gl_postings g JOIN bar_local.journal_entries je ON je.id=g.journal_entry_id
      JOIN bar_local.journal_lines l ON l.entry_id=je.id JOIN bar_local.accounting_accounts ac ON ac.code=l.account_code
      WHERE g.business_id=s.business_id AND g.outlet_id=s.outlet_id AND g.source_id=r.id AND g.operation_id=r.operation_id
        AND g.source_type IN ('sale.return','sale.void') AND je.source_id=r.id AND je.operation_id=r.operation_id) journal ON true
    WHERE r.original_sale_id=orig.id AND r.id<>s.id AND r.business_id=s.business_id AND r.outlet_id=s.outlet_id
      AND EXISTS(SELECT 1 FROM bar_local.stock_movements m WHERE m.operation_id=r.operation_id
        AND m.business_id=s.business_id AND m.outlet_id=s.outlet_id AND m.reason='sale.return.restock')
      AND (op.status IS DISTINCT FROM 'committed' OR allocated.n=0 OR journal.journals<>1
        OR NOT ((allocated.cents=0 AND journal.nc=0 AND journal.ni=0)
          OR (journal.nc=1 AND journal.ni=1 AND journal.cost IS NOT DISTINCT FROM allocated.cents::numeric/100
            AND journal.inventory IS NOT DISTINCT FROM allocated.cents::numeric/100)))
  ) THEN PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Earlier return postings require reconciliation.'); END IF;
  IF NOT EXISTS(SELECT 1 FROM bar_local.next36_source_allocations WHERE original_sale_id=orig.id) THEN
    -- Every direct depletion must reconcile to exactly one line and all of its
    -- lot events, including scope and original receipt cost.
    IF EXISTS(SELECT 1 FROM bar_local.stock_movements m WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id
      AND m.operation_id=orig.operation_id AND m.reason IN ('sale.depletion','sale.recipe.depletion')
      AND (m.reason<>'sale.depletion' OR m.delta>=0 OR
        (SELECT count(*) FROM bar_local.sale_lines l WHERE l.sale_id=orig.id AND l.product_id=m.product_id AND l.quantity=-m.delta)<>1
        OR (SELECT count(*) FROM bar_local.stock_movements x WHERE x.business_id=m.business_id AND x.outlet_id=m.outlet_id
          AND x.operation_id=m.operation_id AND x.product_id=m.product_id AND x.reason='sale.depletion')<>1
        OR (SELECT coalesce(sum(-e.delta_quantity),0) FROM bar_local.stock_lot_events e
          WHERE e.stock_movement_id=m.id AND e.event_kind='allocate')<>-m.delta)) THEN
      PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Original depletion is incomplete.'); END IF;
    SELECT count(*),count(DISTINCT e.id),sum(-e.delta_quantity*origin.unit_cost),
      bool_and(coalesce(e.delta_quantity<0 AND e.business_id=s.business_id AND e.outlet_id=s.outlet_id
        AND e.product_id=m.product_id AND lot.business_id=s.business_id AND lot.outlet_id=s.outlet_id
        AND lot.product_id=m.product_id AND origin.business_id=s.business_id AND origin.outlet_id=s.outlet_id
        AND origin.product_id=m.product_id AND origin.unit_cost>=0,false))
      INTO n,distinct_n,raw_total,typed FROM bar_local.stock_movements m
      JOIN bar_local.stock_lot_events e ON e.stock_movement_id=m.id AND e.event_kind='allocate'
      LEFT JOIN bar_local.stock_lots lot ON lot.id=e.lot_id LEFT JOIN bar_local.stock_movements origin ON origin.id=lot.origin_movement_id
      WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id AND m.operation_id=orig.operation_id AND m.reason='sale.depletion';
    IF n=0 OR n<>distinct_n OR n>4096 OR typed IS DISTINCT FROM true OR round(raw_total,2) IS DISTINCT FROM posted OR
      EXISTS(SELECT 1 FROM bar_local.stock_lot_events e JOIN bar_local.stock_movements m ON m.id=e.stock_movement_id
        WHERE m.operation_id=orig.operation_id AND m.business_id=s.business_id AND m.outlet_id=s.outlet_id
          AND m.reason='sale.depletion' AND e.event_kind='allocate' GROUP BY m.id,e.lot_id HAVING count(*)<>1) THEN
      PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Original lot costs do not match the posting.'); END IF;
    -- Match the product-level posted-cost allocation first, then distribute
    -- each product's own cents among its lots. Allocating globally by lot can
    -- give a product more cents than its original posted share. UUIDs break
    -- ties at each level, and no cent subsequently moves between lots.
    WITH src AS (
      SELECT e.id AS event_id,l.id AS line_id,m.id AS movement_id,lot.id AS lot_id,m.product_id,-e.delta_quantity AS qty,
        origin.unit_cost, floor(-e.delta_quantity*origin.unit_cost*100) AS base,
        (-e.delta_quantity*origin.unit_cost*100)-floor(-e.delta_quantity*origin.unit_cost*100) AS fraction
      FROM bar_local.stock_movements m JOIN bar_local.stock_lot_events e ON e.stock_movement_id=m.id AND e.event_kind='allocate'
      JOIN bar_local.stock_lots lot ON lot.id=e.lot_id JOIN bar_local.stock_movements origin ON origin.id=lot.origin_movement_id
      JOIN bar_local.sale_lines l ON l.sale_id=orig.id AND l.product_id=m.product_id
      WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id AND m.operation_id=orig.operation_id AND m.reason='sale.depletion'
    ), product_totals AS (
      SELECT product_id,sum(qty*unit_cost*100) AS raw_cents FROM src GROUP BY product_id
    ), products AS (
      SELECT product_id,floor(raw_cents) AS base_cents,
        row_number() OVER(ORDER BY raw_cents-floor(raw_cents) DESC,product_id) AS rank,
        sum(floor(raw_cents)) OVER() AS total_base FROM product_totals
    ), lots AS (
      SELECT *,row_number() OVER(PARTITION BY product_id ORDER BY fraction DESC,event_id) AS rank,
        sum(base) OVER(PARTITION BY product_id) AS total_base FROM src
    )
    INSERT INTO bar_local.next36_source_allocations(source_event_id,original_sale_id,original_line_id,journal_id,movement_id,lot_id,quantity,unit_cost,cents)
      SELECT l.event_id,orig.id,l.line_id,j,l.movement_id,l.lot_id,l.qty,l.unit_cost,
        (l.base+CASE WHEN l.rank<=p.base_cents+CASE WHEN p.rank<=posted*100-p.total_base THEN 1 ELSE 0 END-l.total_base
          THEN 1 ELSE 0 END)::bigint FROM lots l JOIN products p USING(product_id);
  END IF;
  SELECT sum(cents) INTO allocated_total FROM bar_local.next36_source_allocations WHERE original_sale_id=orig.id AND journal_id=j;
  IF allocated_total IS DISTINCT FROM posted*100 THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','The original cost allocation changed.'); END IF;
  -- Each current restock event must identify one source allocation and one
  -- original line. Missing links and excess quantities refuse the whole sale.
  SELECT count(*) INTO current_events FROM bar_local.stock_lot_events e JOIN bar_local.stock_movements m ON m.id=e.stock_movement_id
    WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id AND m.operation_id=s.operation_id
      AND m.reason='sale.return.restock' AND e.event_kind IN ('return_restore','return_quarantine');
  IF current_events=0 OR current_events>4096 OR EXISTS(
    SELECT 1 FROM bar_local.stock_movements m LEFT JOIN bar_local.stock_lot_events e ON e.stock_movement_id=m.id
      AND e.event_kind IN ('return_restore','return_quarantine')
    WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id AND m.operation_id=s.operation_id AND m.reason='sale.return.restock'
    GROUP BY m.id,m.delta HAVING coalesce(sum(e.delta_quantity),0)<>m.delta) THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Return movement is not fully linked.'); END IF;
  FOR rec IN
    SELECT e.id AS event_id,e.delta_quantity,e.business_id,e.outlet_id,e.product_id,e.linked_lot_id,e.reference,
      restored.parent_lot_id,restored.origin_movement_id,restored.business_id AS restored_business,
      restored.outlet_id AS restored_outlet,restored.product_id AS restored_product,
      m.id AS movement_id,m.reference AS movement_reference,m.product_id AS movement_product,m.delta AS movement_qty,
      src.source_event_id,src.original_line_id,src.quantity AS source_qty,src.cents AS source_cents,src.unit_cost,
      src.movement_id AS source_movement,rl.id AS return_line_id,rl.quantity AS return_quantity,a.quantity AS allocation_quantity
    FROM bar_local.stock_movements m JOIN bar_local.stock_lot_events e ON e.stock_movement_id=m.id
      AND e.event_kind IN ('return_restore','return_quarantine')
    LEFT JOIN bar_local.stock_lots restored ON restored.id=e.lot_id
    LEFT JOIN bar_local.next36_source_allocations src ON src.original_sale_id=orig.id AND src.lot_id=e.linked_lot_id
      AND src.movement_id::text=e.reference
    LEFT JOIN bar_local.sale_return_line_allocations a ON a.return_sale_id=s.id AND a.original_sale_id=orig.id
      AND a.original_sale_line_id=src.original_line_id AND a.business_id=s.business_id
    LEFT JOIN bar_local.sale_lines rl ON rl.id=a.return_sale_line_id AND rl.sale_id=s.id AND rl.product_id=m.product_id
    WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id AND m.operation_id=s.operation_id AND m.reason='sale.return.restock'
    ORDER BY src.source_event_id,e.id
  LOOP
    mapped_events:=mapped_events+1;
    IF rec.source_event_id IS NULL OR rec.return_line_id IS NULL OR rec.delta_quantity<=0
      OR rec.business_id<>s.business_id OR rec.outlet_id<>s.outlet_id OR rec.product_id<>rec.movement_product
      OR rec.restored_business IS DISTINCT FROM s.business_id OR rec.restored_outlet IS DISTINCT FROM s.outlet_id
      OR rec.restored_product IS DISTINCT FROM rec.movement_product OR rec.return_quantity IS DISTINCT FROM -rec.allocation_quantity
      OR rec.movement_qty IS DISTINCT FROM rec.allocation_quantity
      OR rec.parent_lot_id IS DISTINCT FROM rec.linked_lot_id OR rec.origin_movement_id IS DISTINCT FROM rec.movement_id
      OR (rec.movement_reference IS DISTINCT FROM (orig.id::text||':line:'||rec.original_line_id::text)
        AND rec.movement_reference IS DISTINCT FROM ('post-close:'||orig.id::text||':line:'||rec.original_line_id::text)) THEN
      PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Return lot provenance is incomplete.'); END IF;
    SELECT coalesce(sum(quantity),0),coalesce(sum(cents),0) INTO prior_qty,prior_cents
      FROM bar_local.next36_return_allocations WHERE source_event_id=rec.source_event_id;
    restored:=prior_qty+rec.delta_quantity;
    IF restored>rec.source_qty OR prior_cents>rec.source_cents OR prior_cents IS DISTINCT FROM
      (CASE WHEN prior_qty=rec.source_qty THEN rec.source_cents
        ELSE least(rec.source_cents,round(prior_qty*rec.unit_cost*100)::bigint) END) THEN
      PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Return exceeds the source lot allocation.'); END IF;
    target:=CASE WHEN restored=rec.source_qty THEN rec.source_cents
      ELSE least(rec.source_cents,round(restored*rec.unit_cost*100)::bigint) END;
    IF target<prior_cents THEN PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Prior lot cost requires reconciliation.'); END IF;
    INSERT INTO bar_local.next36_return_allocations(return_event_id,source_event_id,return_sale_id,return_line_id,operation_id,quantity,cents)
      VALUES(rec.event_id,rec.source_event_id,s.id,rec.return_line_id,s.operation_id,rec.delta_quantity,target-prior_cents);
    total:=total+target-prior_cents;
  END LOOP;
  IF mapped_events<>current_events OR EXISTS(
    SELECT 1 FROM bar_local.next36_source_allocations a WHERE a.original_sale_id=orig.id AND a.journal_id<>j) THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Return allocation is ambiguous.'); END IF;
  IF total>0 AND (NOT EXISTS(SELECT 1 FROM bar_local.accounting_accounts a WHERE a.active AND a.type='expense'
      AND (a.code='5000' OR EXISTS(SELECT 1 FROM bar_local.pos_gl_mappings m WHERE m.business_id=s.business_id
        AND m.outlet_id=s.outlet_id AND m.active AND m.mapping_type='comp_cost' AND lower(m.source_key)='cogs' AND m.account_code=a.code)))
    OR NOT EXISTS(SELECT 1 FROM bar_local.accounting_accounts a WHERE a.active AND a.type='asset'
      AND (a.code='1200' OR EXISTS(SELECT 1 FROM bar_local.pos_gl_mappings m WHERE m.business_id=s.business_id
        AND m.outlet_id=s.outlet_id AND m.active AND m.mapping_type='comp_cost' AND lower(m.source_key)='inventory' AND m.account_code=a.code)))) THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Active cost accounts are required.'); END IF;
  RETURN -(total::numeric/100);
END;
$$;
ALTER TABLE bar_local.next36_source_allocations OWNER TO bar_local_migrator;
ALTER TABLE bar_local.next36_return_allocations OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.next36_source_allocations,bar_local.next36_return_allocations FROM PUBLIC,bar_local_runtime;
ALTER FUNCTION bar_local.next36_ledger_immutable() OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.sale_source_cogs_amount(uuid,uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.next36_ledger_immutable(),bar_local.sale_source_cogs_amount(uuid,uuid) FROM PUBLIC,bar_local_runtime;
