-- Keep liquor-count movement explanations on the same authoritative operation
-- sequence as the count itself. Transaction timestamps can precede lock waits,
-- so created_at alone is not a reliable boundary for concurrent stock writes.

CREATE INDEX IF NOT EXISTS liquor_count_records_lot_operation_idx
  ON bar_local.liquor_count_records(business_id,outlet_id,lot_id,operation_id);
CREATE INDEX IF NOT EXISTS stock_lot_events_linked_return_idx
  ON bar_local.stock_lot_events(business_id,outlet_id,linked_lot_id,stock_movement_id)
  WHERE event_kind IN ('return_restore','return_quarantine');

CREATE OR REPLACE FUNCTION bar_local.guard_liquor_count_lot_origin()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM bar_local.stock_lots l
      LEFT JOIN bar_local.stock_movements origin
        ON origin.id=l.origin_movement_id
       AND origin.business_id=l.business_id
       AND origin.outlet_id=l.outlet_id
       AND origin.product_id=l.product_id
     WHERE l.id=NEW.lot_id
       AND l.business_id=NEW.business_id
       AND l.outlet_id=NEW.outlet_id
       AND l.product_id=NEW.product_id
       AND l.source_kind<>'manual_registration'
       AND (origin.id IS NOT NULL OR l.source_kind='legacy_unallocated')
  ) THEN
    PERFORM bar_local.raise_business('COUNT_LOT_NOT_ON_HAND',
      'This traceability-only lot is not part of recorded on-hand stock and cannot be blind-counted. Choose an active stock lot or reconcile its provenance first.');
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.guard_liquor_count_lot_origin() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_liquor_count_lot_origin() FROM PUBLIC,bar_local_runtime;
DROP TRIGGER IF EXISTS liquor_count_lot_origin_guard ON bar_local.liquor_count_records;
CREATE TRIGGER liquor_count_lot_origin_guard
  BEFORE INSERT ON bar_local.liquor_count_records
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_liquor_count_lot_origin();

-- Return stock is placed in a new child lot, linked to the depleted source lot.
-- Include those linked return events in the source lot's reconciliation window,
-- but keep the child lot identity visible so the report never implies that the
-- returned quantity was added back to the source lot itself.
CREATE FUNCTION bar_local.liquor_count_movement_breakdown(
  p_business_id uuid,p_outlet_id uuid,p_count_id uuid
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_lot_id uuid;
  v_count_operation_id uuid;
  v_count_sequence bigint;
  v_prior_count_sequence bigint;
  v_origin_sequence bigint;
  v_start_sequence bigint;
  v_rows jsonb;
BEGIN
  SELECT c.lot_id,c.operation_id,count_op.commit_sequence,
         COALESCE(origin_op.commit_sequence,CASE WHEN l.source_kind='legacy_unallocated' THEN 0 END)
    INTO v_lot_id,v_count_operation_id,v_count_sequence,v_origin_sequence
    FROM bar_local.liquor_count_records c
    JOIN bar_local.operations count_op
      ON count_op.operation_id=c.operation_id
     AND count_op.business_id=c.business_id
     AND count_op.outlet_id=c.outlet_id
     AND count_op.status='committed'
     AND count_op.command='stock.liquor_count'
    JOIN bar_local.stock_lots l
      ON l.id=c.lot_id AND l.business_id=c.business_id AND l.outlet_id=c.outlet_id
    LEFT JOIN bar_local.stock_movements origin_movement
      ON origin_movement.id=l.origin_movement_id
     AND origin_movement.business_id=l.business_id
     AND origin_movement.outlet_id=l.outlet_id
     AND origin_movement.product_id=l.product_id
    LEFT JOIN bar_local.operations origin_op
      ON origin_op.operation_id=origin_movement.operation_id
     AND origin_op.business_id=l.business_id
     AND origin_op.status='committed'
   WHERE c.id=p_count_id AND c.business_id=p_business_id AND c.outlet_id=p_outlet_id;

  IF v_lot_id IS NULL OR v_count_sequence IS NULL OR v_origin_sequence IS NULL THEN
    PERFORM bar_local.raise_business('COUNT_SEQUENCE_UNAVAILABLE',
      'The saved count or lot origin has no verifiable local operation sequence. Movement reconciliation is unavailable; refresh and have a manager review the lot history.');
  END IF;

  IF EXISTS (
    SELECT 1
      FROM bar_local.liquor_count_records prior_count
      LEFT JOIN bar_local.operations prior_op ON prior_op.operation_id=prior_count.operation_id
       AND prior_op.business_id=prior_count.business_id
       AND prior_op.outlet_id=prior_count.outlet_id
     WHERE prior_count.business_id=p_business_id
       AND prior_count.outlet_id=p_outlet_id
       AND prior_count.lot_id=v_lot_id
       AND prior_count.id<>p_count_id
       AND (prior_op.operation_id IS NULL OR prior_op.status<>'committed' OR prior_op.commit_sequence IS NULL)
  ) THEN
    PERFORM bar_local.raise_business('COUNT_SEQUENCE_UNAVAILABLE',
      'An earlier saved count is missing its committed operation sequence. Movement reconciliation is unavailable; refresh and have a manager review the lot history.');
  END IF;

  SELECT max(prior_op.commit_sequence)
    INTO v_prior_count_sequence
    FROM bar_local.liquor_count_records prior_count
    JOIN bar_local.operations prior_op ON prior_op.operation_id=prior_count.operation_id
     AND prior_op.business_id=p_business_id
     AND prior_op.outlet_id=prior_count.outlet_id
     AND prior_op.status='committed'
     AND prior_op.command='stock.liquor_count'
   WHERE prior_count.business_id=p_business_id
     AND prior_count.outlet_id=p_outlet_id
     AND prior_count.lot_id=v_lot_id
     AND prior_count.id<>p_count_id
     AND prior_op.commit_sequence<v_count_sequence;

  v_start_sequence:=GREATEST(COALESCE(v_prior_count_sequence,v_origin_sequence),v_origin_sequence);
  IF v_start_sequence>=v_count_sequence THEN
    PERFORM bar_local.raise_business('COUNT_SEQUENCE_UNAVAILABLE',
      'The saved lot/count sequence is out of order. Movement reconciliation is unavailable; refresh and review the lot history.');
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'reason',x.reason,'reference',x.reference,'event_kind',x.event_kind,
      'linked_lot_id',x.linked_lot_id,'event_lot_id',x.event_lot_id,'event_lot_code',x.event_lot_code,
      'quantity',round(x.net_quantity,6)::text,
      'frozen_cost',CASE WHEN x.uncosted_rows>0 THEN NULL ELSE round(x.frozen_cost,2)::text END
    ) ORDER BY x.reason,x.reference,x.event_kind,x.event_lot_id),'[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT m.reason,m.reference,e.event_kind,e.linked_lot_id,e.lot_id AS event_lot_id,
             event_lot.lot_code AS event_lot_code,
             sum(e.delta_quantity) AS net_quantity,
             count(*) FILTER(WHERE m.unit_cost IS NULL)::integer AS uncosted_rows,
             sum(abs(e.delta_quantity)*m.unit_cost) AS frozen_cost
        FROM bar_local.stock_lot_events e
        JOIN bar_local.stock_movements m ON m.id=e.stock_movement_id
         AND m.business_id=p_business_id AND m.outlet_id=p_outlet_id
         AND m.product_id=e.product_id
        JOIN bar_local.operations movement_op ON movement_op.operation_id=m.operation_id
         AND movement_op.business_id=p_business_id
         AND movement_op.status='committed'
         AND movement_op.commit_sequence IS NOT NULL
        JOIN bar_local.stock_lots event_lot ON event_lot.id=e.lot_id
         AND event_lot.business_id=p_business_id AND event_lot.outlet_id=p_outlet_id
       WHERE e.business_id=p_business_id AND e.outlet_id=p_outlet_id
         AND (
           e.lot_id=v_lot_id
           OR (e.linked_lot_id=v_lot_id AND e.event_kind IN ('return_restore','return_quarantine'))
         )
         AND movement_op.commit_sequence>v_start_sequence
         AND movement_op.commit_sequence<=v_count_sequence
         AND movement_op.operation_id<>v_count_operation_id
       GROUP BY m.reason,m.reference,e.event_kind,e.linked_lot_id,e.lot_id,event_lot.lot_code
    ) x;
  RETURN v_rows;
END;
$$;
ALTER FUNCTION bar_local.liquor_count_movement_breakdown(uuid,uuid,uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.liquor_count_movement_breakdown(uuid,uuid,uuid) FROM PUBLIC,bar_local_runtime;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_stock_count_sequence_reconciliation;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_stock_count_sequence_reconciliation(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_outlet uuid;
  v_result jsonb;
  v_rows jsonb;
BEGIN
  IF p_query IS DISTINCT FROM 'reports.liquor_count_variance' THEN
    RETURN bar_local.query_dispatch_before_stock_count_sequence_reconciliation(
      p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;

  v_ctx:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_feature('inventory_advanced');
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'inventory.view');
  v_outlet:=bar_local.query_outlet(v_ctx,COALESCE(p_filters,'{}'::jsonb));
  v_result:=bar_local.query_dispatch_before_stock_count_sequence_reconciliation(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);

  SELECT COALESCE(jsonb_agg(
      r.value||jsonb_build_object(
        'commit_sequence',count_op.commit_sequence::text,
        'movement_breakdown',bar_local.liquor_count_movement_breakdown(v_ctx.business_id,v_outlet,c.id)
      ) ORDER BY r.ordinality),'[]'::jsonb)
    INTO v_rows
    FROM jsonb_array_elements(COALESCE(v_result->'data','[]'::jsonb)) WITH ORDINALITY r(value,ordinality)
    JOIN bar_local.liquor_count_records c ON c.id=(r.value->>'id')::uuid
     AND c.business_id=v_ctx.business_id AND c.outlet_id=v_outlet
    JOIN bar_local.operations count_op ON count_op.operation_id=c.operation_id
     AND count_op.business_id=c.business_id AND count_op.outlet_id=c.outlet_id
     AND count_op.command='stock.liquor_count' AND count_op.status='committed'
     AND count_op.commit_sequence IS NOT NULL;

  IF jsonb_array_length(COALESCE(v_result->'data','[]'::jsonb))<>jsonb_array_length(v_rows) THEN
    PERFORM bar_local.raise_business('COUNT_SEQUENCE_UNAVAILABLE',
      'One or more saved counts have no verifiable committed operation sequence. Movement reconciliation is unavailable; refresh and review the lot history.');
  END IF;
  RETURN jsonb_set(v_result,'{data}',v_rows,true);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
ALTER FUNCTION bar_local.query_dispatch_before_stock_count_sequence_reconciliation(text,uuid,uuid,bigint,text,jsonb)
  OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_stock_count_sequence_reconciliation(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;
