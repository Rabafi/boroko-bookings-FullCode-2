-- REVIEW CANDIDATE ONLY. Install as a forward migration after 0296 only after
-- isolated qualification. Existing journals are never rewritten.
ALTER FUNCTION bar_local.sale_source_cogs_amount(uuid,uuid)
  RENAME TO sale_source_cogs_amount_before_cumulative_returns;
REVOKE ALL ON FUNCTION bar_local.sale_source_cogs_amount_before_cumulative_returns(uuid,uuid)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.sale_source_cogs_amount(p_sale_id uuid,p_operation_id uuid)
RETURNS numeric LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,bar_local AS $$
DECLARE
  s bar_local.sales%ROWTYPE;
  original bar_local.sales%ROWTYPE;
  op_status text;
  posted numeric;
  inventory numeric;
  n integer;
  inv_n integer;
  raw_current numeric;
  raw_all numeric;
  raw_prior numeric;
  prior_posted numeric;
  original_cost numeric;
  reversal numeric;
  bad boolean;
BEGIN
  SELECT * INTO s FROM bar_local.sales WHERE id=p_sale_id AND operation_id=p_operation_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF s.original_sale_id IS NULL THEN
    RETURN bar_local.sale_source_cogs_amount_before_cumulative_returns(p_sale_id,p_operation_id);
  END IF;
  SELECT status INTO op_status FROM bar_local.operations
   WHERE operation_id=p_operation_id AND business_id=s.business_id AND outlet_id=s.outlet_id;
  -- Historical reads must reflect their own actual posting. Never recompute
  -- old amounts using later returns or alter a posted journal.
  IF op_status='committed' THEN
    SELECT sum(l.debit-l.credit) FILTER (WHERE l.description='Cost of goods sold' AND a.type='expense'),
           sum(l.credit-l.debit) FILTER (WHERE l.description='Inventory relieved' AND a.type='asset'),
           count(*) FILTER (WHERE l.description='Cost of goods sold'),
           count(*) FILTER (WHERE l.description='Inventory relieved')
      INTO posted,inventory,n,inv_n
      FROM bar_local.journal_entries j JOIN bar_local.journal_lines l ON l.entry_id=j.id
      JOIN bar_local.accounting_accounts a ON a.code=l.account_code
     WHERE j.business_id=s.business_id AND j.source_id=s.id AND j.operation_id=s.operation_id
       AND j.source_type IN ('sale.return','sale.void');
    IF n=1 AND inv_n=1 AND posted=inventory AND posted<=0 THEN RETURN posted; END IF;
    RETURN NULL;
  END IF;
  IF op_status IS DISTINCT FROM 'executing' THEN RETURN NULL; END IF;

  -- Ordinary and post-close correction commands already lock this row. Take
  -- the same lock defensively before reading the prior committed allocations.
  SELECT * INTO original FROM bar_local.sales
   WHERE id=s.original_sale_id AND business_id=s.business_id AND outlet_id=s.outlet_id
     AND original_sale_id IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- This candidate handles directly tracked, uniquely linked products only.
  IF EXISTS (SELECT 1 FROM bar_local.sale_lines l WHERE l.sale_id=original.id
              AND coalesce(l.recipe_snapshot,'[]'::jsonb)<>'[]'::jsonb)
     OR EXISTS (SELECT 1 FROM bar_local.sale_lines l WHERE l.sale_id=original.id
                GROUP BY l.product_id HAVING count(*)<>1) THEN
    RETURN bar_local.sale_source_cogs_amount_before_cumulative_returns(p_sale_id,p_operation_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM bar_local.stock_movements m WHERE m.business_id=s.business_id
      AND m.outlet_id=s.outlet_id AND m.operation_id=s.operation_id AND m.reason='sale.return.restock') THEN RETURN NULL; END IF;

  SELECT sum(l.debit-l.credit) FILTER (WHERE l.description='Cost of goods sold' AND a.type='expense'),
         sum(l.credit-l.debit) FILTER (WHERE l.description='Inventory relieved' AND a.type='asset'),
         count(*) FILTER (WHERE l.description='Cost of goods sold'),count(*) FILTER (WHERE l.description='Inventory relieved')
    INTO posted,inventory,n,inv_n
    FROM bar_local.journal_entries j JOIN bar_local.journal_lines l ON l.entry_id=j.id
    JOIN bar_local.accounting_accounts a ON a.code=l.account_code
   WHERE j.business_id=s.business_id AND j.source_type='sale' AND j.source_id=original.id
     AND j.operation_id=original.operation_id;
  original_cost := bar_local.sale_source_cogs_amount_before_cumulative_returns(original.id,original.operation_id);
  -- A zero-cost original has no COGS pair by design. Missing pairs for a
  -- nonzero original are not evidence of a zero cost.
  IF original_cost IS NULL OR original_cost<0 OR
     NOT ((original_cost=0 AND n=0 AND inv_n=0) OR
          (n=1 AND inv_n=1 AND posted IS NOT NULL AND posted>=0
            AND posted IS NOT DISTINCT FROM inventory AND posted IS NOT DISTINCT FROM original_cost))
    THEN
      PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','The original posted cost cannot be verified. Review the sale before returning it.');
  END IF;
  posted := original_cost;

  -- Read all restocked corrections for this original, including this one.
  -- Every event must trace to an allocated source lot and source movement.
  WITH returns AS (
    SELECT r.id,r.operation_id FROM bar_local.sales r
    LEFT JOIN bar_local.operations op ON op.operation_id=r.operation_id
      AND op.business_id=r.business_id AND op.outlet_id=r.outlet_id
    WHERE r.original_sale_id=original.id AND r.business_id=s.business_id AND r.outlet_id=s.outlet_id
      AND (r.id=s.id OR op.status='committed')
  ), events AS (
    SELECT r.id AS sale_id,e.delta_quantity,origin.unit_cost,
      coalesce(e.delta_quantity>0 AND e.business_id=s.business_id AND e.outlet_id=s.outlet_id
        AND e.product_id=m.product_id AND lot.business_id=s.business_id AND lot.outlet_id=s.outlet_id
        AND lot.product_id=m.product_id AND origin.business_id=s.business_id AND origin.outlet_id=s.outlet_id
        AND origin.product_id=m.product_id AND origin.unit_cost>=0
        AND restored.business_id=s.business_id AND restored.outlet_id=s.outlet_id
        AND restored.product_id=m.product_id AND restored.origin_movement_id=m.id AND restored.parent_lot_id=lot.id
        AND src.business_id=s.business_id AND src.outlet_id=s.outlet_id AND src.product_id=m.product_id
        AND src.operation_id=original.operation_id AND src.reason='sale.depletion'
        AND EXISTS (SELECT 1 FROM bar_local.sale_return_line_allocations ra
          WHERE ra.business_id=s.business_id AND ra.original_sale_id=original.id
            AND ra.original_sale_line_id=ol.id AND ra.return_sale_id=r.id
            AND ((ra.post_close_operation_id IS NULL AND m.reference=original.id::text||':line:'||ol.id::text)
              OR (ra.post_close_operation_id=r.operation_id AND m.reference='post-close:'||original.id::text||':line:'||ol.id::text)))
        AND EXISTS (SELECT 1 FROM bar_local.stock_lot_events a WHERE a.stock_movement_id=src.id
          AND a.lot_id=lot.id AND a.event_kind='allocate' AND a.delta_quantity<0),false) AS valid
    FROM returns r JOIN bar_local.stock_movements m ON m.operation_id=r.operation_id
      AND m.business_id=s.business_id AND m.outlet_id=s.outlet_id AND m.reason='sale.return.restock'
    LEFT JOIN bar_local.stock_lot_events e ON e.stock_movement_id=m.id
      AND e.event_kind IN ('return_restore','return_quarantine')
    LEFT JOIN bar_local.stock_lots lot ON lot.id=e.linked_lot_id
    LEFT JOIN bar_local.stock_lots restored ON restored.id=e.lot_id
    LEFT JOIN bar_local.stock_movements origin ON origin.id=lot.origin_movement_id
    LEFT JOIN bar_local.stock_movements src ON src.id::text=e.reference
    LEFT JOIN bar_local.sale_lines ol ON ol.sale_id=original.id AND ol.product_id=m.product_id
  )
  SELECT bool_and(valid),sum(delta_quantity*unit_cost) FILTER (WHERE sale_id=s.id),sum(delta_quantity*unit_cost)
    INTO bad,raw_current,raw_all FROM events;
  IF bad IS DISTINCT FROM true OR raw_current IS NULL OR raw_all IS NULL THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Original lot cost evidence is incomplete. Review the sale before returning it.');
  END IF;
  -- Every restored movement must be fully explained, and a source lot cannot
  -- be restored beyond its original allocation across any correction.
  IF EXISTS (
    SELECT 1 FROM bar_local.stock_movements m JOIN bar_local.sales r ON r.operation_id=m.operation_id
     AND r.business_id=m.business_id AND r.outlet_id=m.outlet_id
    LEFT JOIN bar_local.stock_lot_events e ON e.stock_movement_id=m.id
      AND e.event_kind IN ('return_restore','return_quarantine')
    WHERE r.original_sale_id=original.id AND r.business_id=s.business_id AND r.outlet_id=s.outlet_id
      AND m.reason='sale.return.restock' AND (r.id=s.id OR EXISTS (SELECT 1 FROM bar_local.operations op
        WHERE op.operation_id=r.operation_id AND op.status='committed'))
    GROUP BY m.id,m.delta HAVING coalesce(sum(e.delta_quantity),0)<>m.delta
  ) OR EXISTS (
    SELECT 1 FROM bar_local.stock_lot_events e JOIN bar_local.stock_movements m ON m.id=e.stock_movement_id
    JOIN bar_local.sales r ON r.operation_id=m.operation_id AND r.business_id=m.business_id AND r.outlet_id=m.outlet_id
    WHERE r.original_sale_id=original.id AND r.business_id=s.business_id AND r.outlet_id=s.outlet_id
      AND m.reason='sale.return.restock' AND e.event_kind IN ('return_restore','return_quarantine')
      AND (r.id=s.id OR EXISTS (SELECT 1 FROM bar_local.operations op WHERE op.operation_id=r.operation_id AND op.status='committed'))
    GROUP BY e.reference,e.linked_lot_id
    HAVING sum(e.delta_quantity)>(SELECT coalesce(sum(-a.delta_quantity),0) FROM bar_local.stock_lot_events a
      WHERE a.stock_movement_id::text=e.reference AND a.lot_id=e.linked_lot_id AND a.event_kind='allocate')
  ) THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Restored quantities exceed or do not match their source lots.');
  END IF;
  -- A previous restock requires one journal and a balanced COGS pair, or no
  -- COGS pair when its rounded allocation was zero.
  IF EXISTS (
    SELECT 1 FROM bar_local.sales r
    WHERE r.original_sale_id=original.id AND r.id<>s.id AND r.business_id=s.business_id AND r.outlet_id=s.outlet_id
      AND EXISTS (SELECT 1 FROM bar_local.stock_movements m WHERE m.operation_id=r.operation_id
        AND m.business_id=r.business_id AND m.outlet_id=r.outlet_id AND m.reason='sale.return.restock')
      AND (NOT EXISTS (SELECT 1 FROM bar_local.operations op WHERE op.operation_id=r.operation_id
        AND op.business_id=r.business_id AND op.outlet_id=r.outlet_id AND op.status='committed') OR NOT EXISTS (
        SELECT 1 FROM bar_local.journal_entries j LEFT JOIN bar_local.journal_lines l ON l.entry_id=j.id
        LEFT JOIN bar_local.accounting_accounts a ON a.code=l.account_code
        WHERE j.source_id=r.id AND j.business_id=r.business_id AND j.operation_id=r.operation_id
          AND j.source_type IN ('sale.return','sale.void') GROUP BY j.id
        HAVING (count(*) FILTER (WHERE l.description='Cost of goods sold')=0
            AND count(*) FILTER (WHERE l.description='Inventory relieved')=0)
          OR (count(*) FILTER (WHERE l.description='Cost of goods sold' AND a.type='expense')=1
            AND count(*) FILTER (WHERE l.description='Inventory relieved' AND a.type='asset')=1
            AND sum(l.credit-l.debit) FILTER (WHERE l.description='Cost of goods sold')=
                sum(l.debit-l.credit) FILTER (WHERE l.description='Inventory relieved')))
      )
  ) THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','A prior restock has no verifiable cost journal.');
  END IF;
  -- Compare the cumulative target with actual previously posted reversals.
  SELECT coalesce(sum(l.credit-l.debit),0) INTO prior_posted
    FROM bar_local.sales r JOIN bar_local.journal_entries j ON j.source_id=r.id
      AND j.business_id=r.business_id AND j.operation_id=r.operation_id AND j.source_type IN ('sale.return','sale.void')
    JOIN bar_local.journal_lines l ON l.entry_id=j.id
    JOIN bar_local.accounting_accounts a ON a.code=l.account_code AND a.type='expense'
   WHERE r.original_sale_id=original.id AND r.id<>s.id AND r.business_id=s.business_id
     AND r.outlet_id=s.outlet_id AND l.description='Cost of goods sold';
  raw_prior := raw_all-raw_current;
  -- Old per-return rounding can differ from the cumulative target by a
  -- cent. Never transfer an unbounded historical discrepancy to this return.
  -- Larger drift requires an explicit accounting reconciliation.
  IF raw_current<0 OR raw_prior<0 OR prior_posted<0 OR prior_posted>posted
     OR abs(prior_posted-round(raw_prior,2))>0.01
     OR (round(raw_prior,2)=0 AND prior_posted<>0)
     OR round(raw_all,2)>posted OR round(raw_all,2)<prior_posted THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Posted cost and cumulative lot returns require reconciliation.');
  END IF;
  reversal := round(raw_all,2)-prior_posted;
  -- The source journal writer omits the COGS pair when either mapping is
  -- unavailable. A nonzero reversal must never silently disappear.
  IF reversal<>0 AND (
    NOT EXISTS (SELECT 1 FROM bar_local.accounting_accounts a WHERE a.active AND a.type='expense'
      AND (a.code='5000' OR EXISTS (SELECT 1 FROM bar_local.pos_gl_mappings m
        WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id AND m.active
          AND m.mapping_type='comp_cost' AND lower(m.source_key)='cogs' AND m.account_code=a.code))) OR
    NOT EXISTS (SELECT 1 FROM bar_local.accounting_accounts a WHERE a.active AND a.type='asset'
      AND (a.code='1200' OR EXISTS (SELECT 1 FROM bar_local.pos_gl_mappings m
        WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id AND m.active
          AND m.mapping_type='comp_cost' AND lower(m.source_key)='inventory' AND m.account_code=a.code)))
  ) THEN
    PERFORM bar_local.raise_business('RETURN_COST_RECONCILIATION_REQUIRED','Active cost and inventory accounts are required to post this return.');
  END IF;
  RETURN -reversal;
END;
$$;
ALTER FUNCTION bar_local.sale_source_cogs_amount(uuid,uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.sale_source_cogs_amount(uuid,uuid) FROM PUBLIC,bar_local_runtime;
